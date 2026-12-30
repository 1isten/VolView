import { computed, nextTick, onScopeDispose, reactive } from 'vue';
import type { RGBAColor } from '@kitware/vtk.js/types';

import { urlsToDataSources } from '@/src/actions/loadUserFiles';
import { importDataSources } from '@/src/io/import/importDataSources';
import { untilLoaded } from '@/src/composables/untilLoaded';
import { useDatasetStore } from '@/src/store/datasets';
import { useImageCacheStore } from '@/src/store/image-cache';
import { useLoadDataStore } from '@/src/store/load-data';
import { useViewStore } from '@/src/store/views';
import { useSegmentationStore } from '@/src/segmentation/store';
import { useSegmentStore } from '@/src/segmentation/segments';
import {
  allocateLabelmap,
  labelmapScalars,
} from '@/src/segmentation/io/labelmap';
import { boundScalars } from '@/src/segmentation/masks/overlap';
import { maskOffset } from '@/src/segmentation/geometry';
import { useToolStore } from '@/src/store/tools';
import { Tools } from '@/src/store/tools/types';
import type {
  ReviewBootstrap,
  ReviewElectronBridge,
  ReviewMaskAttachment,
  ReviewUnit,
  ReviewViewing,
} from './types';

const REVIEW_DWELL_MS = 420;
const PLAYBACK_DELAY_MS = 1100;
// Nested review masks stay distinct on bright images: the editable candidate
// gets a light fill, the retained region a stronger one, and both a thick
// full-opacity outline.

type ReviewEmitter = {
  on(event: string, handler: (payload: any) => void): unknown;
  off(event: string, handler: (payload: any) => void): unknown;
};

const viewKey = (unitId: string, frameId: string) =>
  `${unitId}\u0000${frameId}`;

function explain(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^ReviewBrokerError:\s*/i, '')
    .replace(/^Error:\s*/i, '');
}

function decodeMask(data: string, expectedLength: number) {
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new Error('候选 ROI 掩膜不是有效的 base64 数据。');
  }
  if (binary.length !== expectedLength) {
    throw new Error(
      `ROI 掩膜大小为 ${binary.length} 字节，预期 ${expectedLength} 字节。`
    );
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function encodeBytes(bytes: Uint8Array) {
  const chunk = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + chunk, bytes.length))
    );
  }
  return btoa(binary);
}

export function useReviewMode(emitter: ReviewEmitter) {
  const datasetStore = useDatasetStore();
  const imageCacheStore = useImageCacheStore();
  const viewStore = useViewStore();
  const segmentationStore = useSegmentationStore();
  const registry = useSegmentStore().segments;
  const toolStore = useToolStore();

  const state = reactive({
    active: false,
    loading: false,
    ready: false,
    error: '',
    title: '',
    subtitle: '',
    sessionId: '',
    units: [] as ReviewUnit[],
    unitIndex: 0,
    frameIndex: 0,
    variant: '',
    currentImageId: '',
    masks: [] as ReviewMaskAttachment[],
    editing: false,
    submitting: false,
    applied: false,
    completed: false,
    playing: false,
    viewing: {} as Record<string, ReviewViewing>,
    loadingLabel: '',
    notice: '',
  });

  let bridge: ReviewElectronBridge | null = null;
  let started = false;
  let disposed = false;
  let toolPrimed = false;
  let loadToken = 0;
  let dwellTimer: ReturnType<typeof setTimeout> | null = null;
  let playbackTimer: ReturnType<typeof setTimeout> | null = null;
  let editBaseline: Uint8Array | null = null;
  const imageIds = new Map<string, string>();
  const loadedUnits = new Set<string>();
  let activeMasks: ReviewMaskAttachment[] = [];
  let activeMaskImageId = '';

  const imageKey = (unitId: string, frameId: string, variant: string) =>
    `${unitId}\u0000${frameId}\u0000${variant}`;

  const currentUnit = computed(() => state.units[state.unitIndex] ?? null);
  const currentFrame = computed(
    () => currentUnit.value?.frames[state.frameIndex] ?? null
  );
  const currentImage = computed(
    () =>
      currentFrame.value?.images.find((image) => image.key === state.variant) ??
      currentFrame.value?.images[0] ??
      null
  );
  const totalFrames = computed(() =>
    state.units.reduce((total, unit) => total + unit.frames.length, 0)
  );
  const viewedCount = computed(() => Object.keys(state.viewing).length);
  const allFramesViewed = computed(
    () => totalFrames.value > 0 && viewedCount.value >= totalFrames.value
  );

  function api() {
    const value = (window as any).$electron?.review as
      | ReviewElectronBridge
      | undefined;
    if (!value) {
      throw new Error('当前窗口不是由模块复核会话打开的，无法访问评审桥。');
    }
    return value;
  }

  function clearDwellTimer() {
    if (dwellTimer) clearTimeout(dwellTimer);
    dwellTimer = null;
  }

  function clearPlaybackTimer() {
    if (playbackTimer) clearTimeout(playbackTimer);
    playbackTimer = null;
  }

  function pausePlayback() {
    state.playing = false;
    clearPlaybackTimer();
  }

  function allMasksVisible() {
    return (
      state.masks.length > 0 &&
      state.masks.every((attachment) => {
        const segment = registry.getSegment(attachment.segmentId);
        return (
          !!segment?.visible && segmentationStore.maskExists(attachment.maskId)
        );
      })
    );
  }

  function chooseVariant(unit: ReviewUnit | null, frameIndex: number) {
    const frame = unit?.frames[frameIndex];
    if (!frame) return '';
    return (
      [...frame.images].sort((a, b) => {
        const preferred = state.variant;
        return Number(b.key === preferred) - Number(a.key === preferred);
      })[0]?.key ?? ''
    );
  }

  function finishLoadError(error: unknown, token: number) {
    if (token !== loadToken) return;
    state.loading = false;
    state.ready = false;
    state.error = explain(error);
  }

  function addMasks(parentId: string, unit: ReviewUnit) {
    const parent = imageCacheStore.getVtkImageData(parentId);
    if (!parent) throw new Error('影像父网格尚未加载，不能导入 ROI 掩膜。');
    const expected = unit.width * unit.height;
    const attachments: ReviewMaskAttachment[] = [];
    segmentationStore.allowOverlap = true;

    for (const mask of unit.masks) {
      const bytes = decodeMask(mask.data, expected);
      const labelmap = allocateLabelmap(parent, 1);
      try {
        const target = labelmapScalars(labelmap);
        for (let index = 0; index < bytes.length; index += 1) {
          if (bytes[index]) target[index] = 1;
        }
        const name = `${unit.label} · ${mask.label}`;
        const color = [...mask.color] as RGBAColor;
        const created = segmentationStore.splitLabelmapIntoMasks(
          parentId,
          labelmap,
          [
            {
              value: 1,
              name,
              color,
              visible: mask.visible,
              locked: !mask.editable,
              fillOpacity: mask.editable ? 0.14 : 0.55,
              outlineOpacity: 1,
            },
          ],
          { ownSegments: false }
        );
        const maskRecord = created[0];
        if (!maskRecord) throw new Error('ROI 掩膜导入未产生可编辑图层。');
        registry.updateSegment(maskRecord.segmentId, {
          name,
          color,
          visible: mask.visible,
          locked: !mask.editable,
          fillOpacity: mask.editable ? 0.14 : 0.55,
          outlineOpacity: 1,
        });
        attachments.push({
          key: mask.key,
          label: mask.label,
          description: mask.description,
          editable: mask.editable,
          color: mask.color,
          maskId: maskRecord.id,
          segmentId: maskRecord.segmentId,
        });
      } finally {
        labelmap.delete();
      }
    }

    const segmentation = segmentationStore.getSegmentationForImage(parentId);
    if (segmentation) {
      segmentationStore.updateSegmentationDisplay(segmentation.id, {
        fillOpacity: 1,
        outlineOpacity: 1,
        outlineThickness: 4,
      });
    }
    return attachments;
  }

  function removeMaskAttachments(attachments: ReviewMaskAttachment[]) {
    for (const attachment of attachments) {
      try {
        registry.deleteSegment(attachment.segmentId);
      } catch {
        /* the segment may already be gone if the session is closing */
      }
    }
  }

  async function ensureUnitLoaded(unit: ReviewUnit) {
    if (loadedUnits.has(unit.id)) return;
    const loadDataStore = useLoadDataStore();
    if (viewStore.visibleViews.length !== 1) {
      viewStore.setLayoutFromGrid([1, 1]);
      await nextTick();
    }
    const total = unit.frames.reduce(
      (count, frame) => count + frame.images.length,
      0
    );
    let index = 0;
    for (const frame of unit.frames) {
      for (const image of frame.images) {
        index += 1;
        const key = imageKey(unit.id, frame.id, image.key);
        if (imageIds.has(key)) continue;
        state.loadingLabel = `正在准备 ${unit.label} 复核影像 ${index} / ${total}`;
        // Loading the same DICOM series twice into VolView merges the frames
        // into a 3D volume. A unique suffix gives each reviewed image its own
        // 192x152x1 dataset, so later frames switch by rebinding the view's
        // data instead of tearing down and reloading the whole viewer.
        const suffix =
          `review-${state.sessionId}-${unit.id}-${frame.id}-${image.key}`.replace(
            /[^a-zA-Z0-9_-]/g,
            '-'
          );
        loadDataStore.setLoadedByBusOptions(suffix, {});
        const sources = urlsToDataSources([image.url], [image.name]);
        const results = await importDataSources(sources, suffix);
        const loaded = results.find(
          (entry) => entry.type === 'data' && !!(entry as any).dataID
        ) as any;
        if (!loaded?.dataID) {
          const failed = results.find((entry) => entry.type === 'error') as any;
          throw new Error(
            failed?.error?.message || `无法在 VolView 中加载 ${image.name}。`
          );
        }
        const parentId = loaded.dataID as string;
        await untilLoaded(parentId);
        const parent = imageCacheStore.getVtkImageData(parentId);
        if (!parent) throw new Error('影像像素尚未准备好。');
        const dimensions = parent.getDimensions();
        if (
          dimensions[0] !== unit.width ||
          dimensions[1] !== unit.height ||
          dimensions[2] !== 1
        ) {
          throw new Error(
            `VolView 影像网格 ${dimensions.join('×')} 与 ROI ${unit.width}×${unit.height} 不一致。`
          );
        }
        imageIds.set(key, parentId);
      }
    }
    loadedUnits.add(unit.id);
  }

  async function loadCurrent(options: { refreshMasks?: boolean } = {}) {
    const unit = currentUnit.value;
    const frame = currentFrame.value;
    if (!unit || !frame) return;
    const image = currentImage.value;
    if (!image) {
      state.error = '当前复核帧没有可加载的影像。';
      return;
    }
    if (image.key !== state.variant) state.variant = image.key;
    const token = ++loadToken;
    const firstVisit = !loadedUnits.has(unit.id);
    clearDwellTimer();
    if (firstVisit) state.loading = true;
    state.ready = false;
    state.editing = false;
    state.error = '';
    state.notice = '';
    state.loadingLabel = `${unit.label} · ${frame.label} · ${image.label}`;
    try {
      await ensureUnitLoaded(unit);
      if (token !== loadToken) return;
      const imageId = imageIds.get(imageKey(unit.id, frame.id, image.key));
      if (!imageId) {
        throw new Error(
          `复核影像尚未加载：${unit.label} ${frame.label} ${image.label}。`
        );
      }
      if (activeMaskImageId !== imageId || options.refreshMasks) {
        if (activeMasks.length) removeMaskAttachments(activeMasks);
        activeMasks = addMasks(imageId, unit);
        activeMaskImageId = imageId;
      }
      const attachments = activeMasks;
      if (viewStore.visibleViews.length !== 1) {
        viewStore.setLayoutFromGrid([1, 1]);
        await nextTick();
      }
      viewStore.setDataForAllViews(imageId);
      const visible = viewStore.visibleViews[0];
      if (visible) viewStore.setActiveView(visible.id);
      await nextTick();
      if (token !== loadToken) return;
      state.masks = attachments;
      state.currentImageId = imageId;
      state.ready = true;
      state.loading = false;
      if (!toolPrimed) {
        toolPrimed = true;
        // The candidate is still locked until the user explicitly starts
        // editing, but opening the Paint tool makes the ROI layers visible.
        toolStore.setCurrentTool(Tools.Paint);
      }
      // Reassigning the same data id schedules another draw now that the
      // candidate/retained layers exist, so the dwell timer observes them.
      viewStore.setDataForAllViews(imageId);
    } catch (error) {
      finishLoadError(error, token);
    }
  }

  async function start() {
    if (started) return;
    started = true;
    state.active = true;
    state.loading = true;
    state.loadingLabel = '正在建立 VolView 复核会话…';
    try {
      bridge = api();
      const bootstrap: ReviewBootstrap = await bridge.bootstrap();
      if (disposed) return;
      if (!bootstrap?.units?.length)
        throw new Error('复核会话没有可查看的影像。');
      state.title = bootstrap.title;
      state.subtitle = bootstrap.subtitle;
      state.sessionId = bootstrap.sessionId;
      state.units = bootstrap.units;
      state.unitIndex = 0;
      state.frameIndex = 0;
      state.variant = chooseVariant(bootstrap.units[0], 0);
      // A review window owns one session. Start from a clean dataset store;
      // afterwards every reviewed frame stays cached so playback only swaps
      // the bound dataset instead of reloading the whole viewer.
      for (const id of [...datasetStore.idsAsSelections]) {
        datasetStore.remove(id);
      }
      datasetStore.removeAll();
      await nextTick();
      await loadCurrent();
      if (!disposed && state.ready && !state.error) {
        // Match MPF Studio's behaviour: the first selected image starts playing
        // as soon as it is visible. Playback intentionally loops this one plane;
        // the reviewer selects S1/S2/S3 explicitly.
        state.playing = true;
        schedulePlayback();
      }
    } catch (error) {
      state.loading = false;
      state.ready = false;
      state.error = explain(error);
    }
  }

  function reportFor(snapshot: {
    unitId: string;
    frameId: string;
    frameIndex: number;
    variant: string;
    imageId: string;
  }) {
    return (async () => {
      if (!bridge) return;
      if (
        !state.active ||
        !state.ready ||
        state.loading ||
        state.editing ||
        document.visibilityState !== 'visible' ||
        state.currentImageId !== snapshot.imageId ||
        currentUnit.value?.id !== snapshot.unitId ||
        currentFrame.value?.id !== snapshot.frameId ||
        state.variant !== snapshot.variant ||
        !allMasksVisible()
      ) {
        return;
      }
      try {
        const response = await bridge.reportFrame({
          unitId: snapshot.unitId,
          frameId: snapshot.frameId,
          variant: snapshot.variant,
          masksVisible: true,
          dwellMs: REVIEW_DWELL_MS,
        });
        if (!response?.accepted) return;
        const key = viewKey(snapshot.unitId, snapshot.frameId);
        const existing = state.viewing[key] ?? {
          unitId: snapshot.unitId,
          frameId: snapshot.frameId,
          frameIndex: snapshot.frameIndex,
          variants: [],
        };
        if (!existing.variants.includes(snapshot.variant)) {
          existing.variants.push(snapshot.variant);
        }
        state.viewing[key] = existing;
      } catch (error) {
        state.error = explain(error);
      }
    })();
  }

  function scheduleDwell() {
    clearDwellTimer();
    if (
      !state.active ||
      !state.ready ||
      state.loading ||
      state.editing ||
      !currentUnit.value ||
      !currentFrame.value ||
      !state.currentImageId
    ) {
      return;
    }
    const snapshot = {
      unitId: currentUnit.value.id,
      frameId: currentFrame.value.id,
      frameIndex: currentFrame.value.index,
      variant: state.variant,
      imageId: state.currentImageId,
    };
    dwellTimer = setTimeout(() => {
      dwellTimer = null;
      void reportFor(snapshot);
    }, REVIEW_DWELL_MS);
  }

  function onRendered(payload: any) {
    if (!state.active || !state.ready || state.loading || state.editing) return;
    if (payload?.imageID !== state.currentImageId) return;
    scheduleDwell();
  }

  emitter.on('render2d', onRendered);
  onScopeDispose(() => {
    disposed = true;
    loadToken += 1;
    clearDwellTimer();
    clearPlaybackTimer();
    emitter.off('render2d', onRendered);
  });

  async function selectUnit(unitIndex: number) {
    const unit = state.units[unitIndex];
    if (
      !unit ||
      state.loading ||
      state.editing ||
      state.applied ||
      state.completed
    ) {
      return;
    }
    pausePlayback();
    state.unitIndex = unitIndex;
    state.frameIndex = 0;
    state.variant = chooseVariant(unit, 0);
    await loadCurrent();
  }

  async function selectFrame(
    unitIndex: number,
    frameIndex: number,
    variant = ''
  ) {
    if (
      state.loading ||
      state.editing ||
      state.applied ||
      state.completed ||
      !state.units[unitIndex]
    ) {
      return;
    }
    if (!state.units[unitIndex].frames[frameIndex]) return;
    pausePlayback();
    state.unitIndex = unitIndex;
    state.frameIndex = frameIndex;
    const nextVariant =
      variant || chooseVariant(state.units[unitIndex], frameIndex);
    state.variant = nextVariant;
    await loadCurrent();
  }

  async function stepFrame(delta: number) {
    const unit = currentUnit.value;
    if (
      !unit ||
      state.loading ||
      state.editing ||
      state.applied ||
      state.completed
    ) {
      return;
    }
    const next =
      (state.frameIndex + delta + unit.frames.length) % unit.frames.length;
    await selectFrame(state.unitIndex, next);
  }

  async function selectVariant(key: string) {
    if (
      key === state.variant ||
      state.loading ||
      state.editing ||
      state.applied ||
      state.completed
    ) {
      return;
    }
    state.variant = key;
    pausePlayback();
    await loadCurrent();
  }

  function nextFrameInUnit() {
    const unit = currentUnit.value;
    if (!unit || !unit.frames.length) return null;
    return (state.frameIndex + 1) % unit.frames.length;
  }

  function schedulePlayback(delay = PLAYBACK_DELAY_MS) {
    clearPlaybackTimer();
    playbackTimer = setTimeout(async () => {
      playbackTimer = null;
      if (!state.playing || disposed) return;
      if (state.loading) {
        schedulePlayback(220);
        return;
      }
      if (state.editing || state.applied || state.completed || !state.ready) {
        pausePlayback();
        return;
      }
      const nextFrame = nextFrameInUnit();
      if (nextFrame === null) {
        pausePlayback();
        return;
      }
      state.frameIndex = nextFrame;
      state.variant = chooseVariant(state.units[state.unitIndex], nextFrame);
      await loadCurrent();
      if (state.playing && !disposed) schedulePlayback();
    }, delay);
  }

  function togglePlayback() {
    if (state.playing) {
      pausePlayback();
      return;
    }
    if (
      !state.ready ||
      state.loading ||
      state.editing ||
      state.applied ||
      state.completed
    ) {
      return;
    }
    state.playing = true;
    schedulePlayback();
  }

  function beginEdit() {
    if (
      !state.ready ||
      state.loading ||
      state.editing ||
      state.applied ||
      state.completed
    ) {
      return;
    }
    const candidate = state.masks.find((mask) => mask.editable);
    if (!candidate) {
      state.error = '当前复核没有可编辑的候选 ROI 图层。';
      return;
    }
    const unit = currentUnit.value;
    if (!unit) return;
    pausePlayback();
    clearDwellTimer();
    state.notice = '';
    try {
      editBaseline = readMask(unit, candidate).bytes.slice();
    } catch (error) {
      state.error = explain(error);
      return;
    }
    registry.updateSegment(candidate.segmentId, {
      locked: false,
      visible: true,
    });
    registry.selectSegment(candidate.segmentId);
    segmentationStore.allowOverlap = true;
    toolStore.setCurrentTool(Tools.Paint);
    state.editing = true;
    state.error = '';
  }

  function readMask(unit: ReviewUnit, attachment: ReviewMaskAttachment) {
    const output = new Uint8Array(unit.width * unit.height);
    const binding = segmentationStore.maskVoxels(attachment.maskId).binding();
    const bounded = boundScalars(binding);
    if (!bounded) return { bytes: output, count: 0 };
    const [i0, i1, j0, j1, k0, k1] = bounded.extent;
    if (i0 < 0 || i1 >= unit.width || j0 < 0 || j1 >= unit.height) {
      throw new Error('ROI 超出当前影像网格，无法提交。');
    }
    if (k0 < 0 || k1 > 0) {
      throw new Error('ROI 不应跨越多个空间层面。');
    }
    let count = 0;
    for (let j = j0; j <= j1; j += 1) {
      for (let i = i0; i <= i1; i += 1) {
        if (bounded.scalars[maskOffset(bounded, i, j, 0)] !== 0) {
          output[j * unit.width + i] = 1;
          count += 1;
        }
      }
    }
    return { bytes: output, count };
  }

  async function submitEdit() {
    const unit = currentUnit.value;
    const candidate = state.masks.find((mask) => mask.editable);
    if (!state.editing || state.submitting || !unit || !candidate || !bridge) {
      return;
    }
    state.submitting = true;
    state.error = '';
    state.notice = '';
    try {
      const { bytes, count } = readMask(unit, candidate);
      const baseline = editBaseline;
      if (
        baseline &&
        bytes.length === baseline.length &&
        bytes.every((value, index) => value === baseline[index])
      ) {
        // Entering edit mode is not an ROI change. Submitting an untouched
        // mask used to invalidate the layer's viewed frames and close the
        // window, which made it look like the reviewed layer had been lost.
        registry.updateSegment(candidate.segmentId, {
          locked: true,
          visible: true,
        });
        editBaseline = null;
        state.editing = false;
        state.notice =
          '未检测到 ROI 修改，未提交；当前层的已查看帧保持不变。无需编辑时可直接完成复核。';
        return;
      }
      if (count === 0) {
        throw new Error('候选 ROI 不能为空，请至少保留一个像素。');
      }
      await bridge.submitMask({
        unitId: unit.id,
        maskKey: candidate.key,
        data: encodeBytes(bytes),
      });
      registry.updateSegment(candidate.segmentId, {
        locked: true,
        visible: true,
      });
      editBaseline = null;
      state.editing = false;
      state.applied = true;
    } catch (error) {
      state.error = explain(error);
    } finally {
      state.submitting = false;
    }
  }

  async function cancelEdit() {
    if (!state.editing || state.submitting) return;
    state.editing = false;
    state.error = '';
    state.notice = '';
    editBaseline = null;
    // Rebuild just this frame's masks from the untouched review assets. The
    // DICOM dataset stays cached, so cancelling no longer reloads the viewer.
    await loadCurrent({ refreshMasks: true });
  }

  async function completeReview() {
    if (
      !bridge ||
      state.submitting ||
      state.editing ||
      state.loading ||
      state.applied ||
      state.completed ||
      !allFramesViewed.value
    ) {
      return;
    }
    state.submitting = true;
    state.error = '';
    try {
      await bridge.complete({ sessionId: state.sessionId });
      state.completed = true;
      pausePlayback();
    } catch (error) {
      state.error = explain(error);
    } finally {
      state.submitting = false;
    }
  }

  async function closeWindow() {
    try {
      await bridge?.close();
    } catch {
      window.close();
    }
  }

  function unitViewedCount(unit: ReviewUnit) {
    return unit.frames.filter(
      (frame) => !!state.viewing[viewKey(unit.id, frame.id)]
    ).length;
  }

  function variantViewed(unitId: string, frameId: string, variant: string) {
    return !!state.viewing[viewKey(unitId, frameId)]?.variants.includes(
      variant
    );
  }

  return {
    state,
    currentUnit,
    currentFrame,
    currentImage,
    totalFrames,
    viewedCount,
    allFramesViewed,
    allMasksVisible,
    start,
    selectUnit,
    selectFrame,
    stepFrame,
    selectVariant,
    togglePlayback,
    beginEdit,
    submitEdit,
    cancelEdit,
    completeReview,
    closeWindow,
    unitViewedCount,
    variantViewed,
  };
}

export type ReviewMode = ReturnType<typeof useReviewMode>;
