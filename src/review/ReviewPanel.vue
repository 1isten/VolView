<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ReviewMode } from './useReviewMode';

const props = defineProps<{ review: ReviewMode }>();
const review = props.review;
const state = review.state;
const collapsed = ref(false);

const progressPercent = computed(() => {
  if (!review.totalFrames.value) return 0;
  return Math.round(
    (review.viewedCount.value / review.totalFrames.value) * 100
  );
});

const navigatingDisabled = computed(
  () => state.loading || state.editing || state.applied || state.completed
);

const canComplete = computed(
  () =>
    review.allFramesViewed.value &&
    !state.loading &&
    !state.editing &&
    !state.submitting &&
    !state.applied &&
    !state.completed
);

const remainingFrames = computed(() =>
  Math.max(0, review.totalFrames.value - review.viewedCount.value)
);

const remainingUnits = computed(() =>
  state.units
    .filter((unit) => review.unitViewedCount(unit) < unit.frames.length)
    .map((unit) => unit.label)
);

function beginEdit() {
  review.beginEdit();
}
</script>

<template>
  <aside class="review-shell" :class="{ collapsed }">
    <header class="review-head">
      <div v-if="!collapsed" class="head-copy">
        <span class="eyebrow">VOLVIEW · 影像复核</span>
        <h1>{{ state.title || '影像复核' }}</h1>
        <p v-if="state.subtitle">{{ state.subtitle }}</p>
      </div>
      <button
        class="collapse"
        type="button"
        :title="collapsed ? '展开复核面板' : '收起复核面板'"
        @click="collapsed = !collapsed"
      >
        {{ collapsed ? '展开' : '收起' }}
      </button>
    </header>

    <template v-if="!collapsed">
      <div v-if="state.error" class="alert" role="alert">
        {{ state.error }}
      </div>
      <div v-if="state.notice" class="notice" role="status">
        {{ state.notice }}
      </div>

      <section class="progress">
        <div class="progress-top">
          <span>已查看帧</span>
          <strong
            >{{ review.viewedCount.value }} /
            {{ review.totalFrames.value }}</strong
          >
        </div>
        <div class="bar"><i :style="{ width: progressPercent + '%' }"></i></div>
        <p class="tiny">
          每帧实际显示并停留片刻才记录；自动播放只循环当前层，请逐层切换
          S1/S2/S3。
        </p>
      </section>

      <div class="units-head">
        <strong>层面</strong>
        <span>点击 S1 / S2 / S3 切换</span>
      </div>
      <section class="units">
        <div
          v-for="(unit, unitIndex) in state.units"
          :key="unit.id"
          class="unit"
        >
          <button
            type="button"
            class="unit-title"
            :class="{ active: state.unitIndex === unitIndex }"
            :disabled="navigatingDisabled"
            :title="`${unit.description} · 点击查看 ${unit.label}`"
            @click="review.selectUnit(unitIndex)"
          >
            <span class="unit-badge">{{ unit.label }}</span>
            <span class="unit-count">
              {{ review.unitViewedCount(unit) }}/{{ unit.frames.length }}
            </span>
          </button>
          <div class="frames">
            <button
              v-for="(frame, frameIndex) in unit.frames"
              :key="frame.id"
              type="button"
              class="frame"
              :class="{
                active:
                  state.unitIndex === unitIndex &&
                  state.frameIndex === frameIndex,
              }"
              :disabled="navigatingDisabled"
              :title="frame.label"
              @click="review.selectFrame(unitIndex, frameIndex)"
            >
              <span>{{ frame.label }}</span>
              <span class="variants">
                <i
                  v-for="image in frame.images"
                  :key="image.key"
                  :class="{
                    seen: review.variantViewed(unit.id, frame.id, image.key),
                  }"
                >
                  {{
                    image.key === 'cw'
                      ? 'C'
                      : image.key === 'n10'
                        ? 'N'
                        : image.key.slice(0, 1).toUpperCase()
                  }}
                </i>
              </span>
            </button>
          </div>
        </div>
      </section>

      <section class="now">
        <div class="now-top">
          <span>当前帧</span>
          <strong>
            {{ review.currentUnit.value?.label }} ·
            {{ review.currentFrame.value?.label }}
          </strong>
        </div>
        <div v-if="review.currentFrame.value" class="contrast-row">
          <button
            v-for="image in review.currentFrame.value.images"
            :key="image.key"
            type="button"
            class="contrast"
            :class="{ active: state.variant === image.key }"
            :disabled="navigatingDisabled"
            @click="review.selectVariant(image.key)"
          >
            {{ image.label }}
          </button>
          <span class="variant-note">原始 DICOM</span>
        </div>
        <div class="transport">
          <button
            type="button"
            :disabled="navigatingDisabled || !state.ready"
            @click="review.stepFrame(-1)"
          >
            ‹ 上一帧
          </button>
          <button
            type="button"
            class="play"
            :disabled="navigatingDisabled || !state.ready"
            title="仅循环当前层，不跨层"
            @click="review.togglePlayback()"
          >
            {{ state.playing ? 'Ⅱ 暂停本层' : '▶ 自动播放本层' }}
          </button>
          <button
            type="button"
            :disabled="navigatingDisabled || !state.ready"
            @click="review.stepFrame(1)"
          >
            下一帧 ›
          </button>
        </div>
      </section>

      <section class="layers">
        <div
          v-for="attachment in state.masks"
          :key="attachment.key"
          class="layer"
        >
          <i
            class="swatch"
            :style="{
              background: `rgb(${attachment.color[0]}, ${attachment.color[1]}, ${attachment.color[2]})`,
            }"
          ></i>
          <span>{{ attachment.label }}</span>
          <small>{{ attachment.editable ? '可编辑' : '只读' }}</small>
        </div>
        <p v-if="state.ready && !review.allMasksVisible()" class="warn">
          请在图层面板中保持候选与质控层可见，否则当前帧不会计入复核进度。
        </p>
        <p v-else class="tiny">
          候选 ROI 来自 FineSeg v3；质控层来自原引擎。右侧 VolView
          面板可切换图层显示。
        </p>
      </section>

      <div v-if="state.loading" class="working">
        <span class="spinner"></span>
        <span>正在加载 {{ state.loadingLabel }}</span>
      </div>
      <div v-else-if="state.applied" class="success">
        <strong>ROI 已提交</strong>
        <p>
          原引擎正在重新计算 retained 与候选计数。此窗口即将由 MPF Studio
          关闭；重新打开后请复核更新后的候选与保留区。
        </p>
      </div>
      <div v-else-if="state.completed" class="success">
        <strong>复核已完成</strong>
        <p>
          已把 {{ review.totalFrames.value }} 帧的可见性报告交回 MPF
          Studio。请切回模块窗口，核对后点击“确认并重建”。
        </p>
        <button type="button" class="btn primary" @click="review.closeWindow()">
          关闭复核窗口
        </button>
      </div>
      <template v-else-if="!state.editing">
        <button
          type="button"
          class="btn edit"
          :disabled="!state.ready || state.loading || state.submitting"
          @click="beginEdit"
        >
          ✎ 可选：修改当前帧 AI ROI
        </button>
        <p class="tiny indent">
          只有需要修改 ROI 时才用编辑；无需修改时，逐层查看完 S1、S2、S3 的 12
          帧后直接点击下方“完成复核”。进入编辑会暂停播放；实际修改并提交后，当前层已查看帧会清零。
        </p>
      </template>
      <template v-else>
        <div class="edit-note">
          <strong
            >Paint 编辑中 · {{ review.currentUnit.value?.label }}
            {{ review.currentFrame.value?.label }}</strong
          >
          <p>
            使用 VolView 右侧 Paint 画笔增删候选
            ROI。<b>只有实际修改后才需要提交</b>；没有修改时请点“取消编辑”，这不会改变数据，也不会清零已查看帧。提交后原引擎会用
            <code>filter_roi</code> 重算 retained。
          </p>
        </div>
        <div class="edit-actions">
          <button
            type="button"
            class="btn primary"
            :disabled="state.submitting"
            @click="review.submitEdit()"
          >
            {{ state.submitting ? '提交中…' : '提交 ROI 修改并重算' }}
          </button>
          <button
            type="button"
            class="btn"
            :disabled="state.submitting"
            @click="review.cancelEdit()"
          >
            取消编辑
          </button>
        </div>
      </template>

      <div v-if="!state.completed && !state.applied" class="complete-block">
        <div class="complete-head">
          <strong>完成复核</strong>
          <span>无需修改 ROI</span>
        </div>
        <p class="complete-hint">
          <template v-if="remainingFrames > 0">
            还需查看 <b>{{ remainingUnits.join('、') }}</b
            >（共 {{ remainingFrames }} 帧）。 无需编辑
            ROI；逐层查看完即可点击下方按钮。
          </template>
          <template v-else>
            12 帧已查看。无需编辑 ROI，点击下方按钮即可交回复核结果。
          </template>
        </p>
        <div class="complete-row">
          <button
            type="button"
            class="btn primary complete"
            :disabled="!canComplete"
            :title="
              canComplete
                ? '提交本次复核报告'
                : `还需查看 ${remainingFrames} 帧`
            "
            @click="review.completeReview()"
          >
            {{
              state.submitting
                ? '提交中…'
                : canComplete
                  ? '✓ 完成复核'
                  : `完成复核（还需 ${remainingFrames} 帧）`
            }}
          </button>
          <button
            type="button"
            class="btn ghost"
            :disabled="state.editing"
            @click="review.closeWindow()"
          >
            关闭
          </button>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.review-shell {
  position: relative;
  width: auto;
  margin: 0;
  padding: 12px 14px 10px;
  border-radius: 0;
  border: 0;
  border-bottom: 1px solid rgba(94, 234, 212, 0.26);
  background:
    radial-gradient(
      340px 130px at 100% 0%,
      rgba(45, 212, 191, 0.12),
      transparent 70%
    ),
    rgba(3, 10, 22, 0.96);
  color: #e6eef8;
  font-family: 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif;
}

.review-shell.collapsed {
  padding: 8px 10px;
}

.review-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.head-copy {
  flex: 1;
  min-width: 0;
}

.eyebrow {
  display: block;
  color: #5eead4;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
}

h1 {
  margin: 3px 0 2px;
  color: #f1f5f9;
  font-size: 17px;
  line-height: 1.25;
  font-weight: 700;
}

.head-copy p {
  margin: 0;
  color: #94a9c2;
  font-size: 11px;
  line-height: 1.45;
}

.collapse {
  flex: 0 0 auto;
  color: #99f6e4;
  border: 1px solid rgba(45, 212, 191, 0.35);
  background: rgba(15, 118, 110, 0.18);
  border-radius: 8px;
  padding: 4px 8px;
  font-size: 11px;
  cursor: pointer;
}

.alert {
  margin-top: 10px;
  padding: 8px 9px;
  border-radius: 8px;
  border: 1px solid rgba(251, 113, 133, 0.42);
  background: rgba(251, 113, 133, 0.12);
  color: #fecdd3;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
}

.notice {
  margin-top: 10px;
  padding: 8px 9px;
  border-radius: 8px;
  border: 1px solid rgba(56, 189, 248, 0.32);
  background: rgba(14, 116, 144, 0.14);
  color: #bae6fd;
  font-size: 11px;
  line-height: 1.45;
}

.progress {
  margin-top: 11px;
}

.progress-top,
.now-top {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  color: #94a9c2;
  font-size: 11px;
}

.progress-top strong,
.now-top strong {
  color: #ccfbf1;
  font-size: 12px;
}

.bar {
  height: 5px;
  margin: 5px 0 4px;
  border-radius: 999px;
  overflow: hidden;
  background: #17304a;
}

.bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #0d9488, #5eead4);
  transition: width 0.2s ease;
}

.tiny {
  margin: 0;
  color: #8298b2;
  font-size: 10.5px;
  line-height: 1.45;
}

.tiny.indent {
  margin: 5px 2px 0;
}

.warn {
  margin: 6px 0 0;
  color: #fcd34d;
  font-size: 10.5px;
  line-height: 1.45;
}

.units-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-top: 8px;
  color: #8fa6c0;
  font-size: 10px;
}

.units-head strong {
  color: #dbeafe;
  font-size: 11px;
}

.units {
  margin-top: 3px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.unit {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  align-items: stretch;
  gap: 4px;
}

.unit-title {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  padding: 2px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: center;
  cursor: pointer;
  height: 34px;
}

.unit-title:hover:not(:disabled) {
  border-color: #2c5f70;
  background: rgba(16, 72, 90, 0.45);
}

.unit-title.active {
  border-color: #2dd4bf;
  background: rgba(45, 212, 191, 0.12);
}

.unit-title:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.unit-badge {
  min-width: 24px;
  text-align: center;
  padding: 1px 5px;
  border-radius: 5px;
  background: #113d47;
  border: 1px solid #1e6570;
  color: #99f6e4;
  font-weight: 700;
  line-height: 1.15;
  font-size: 10px;
}

.unit-count {
  color: #8fa6c0;
  font-size: 9px;
  line-height: 1;
}

.frames {
  display: contents;
}

.frame {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 5px;
  border-radius: 7px;
  border: 1px solid #263d56;
  background: #0a1728;
  color: #b9cbe0;
  font-size: 11px;
  cursor: pointer;
  min-width: 0;
  height: 34px;
}

.frame:hover:not(:disabled) {
  border-color: #3d8f9f;
  color: #f0fdfa;
}

.frame.active {
  border-color: #2dd4bf;
  background: #12343e;
  color: #ccfbf1;
  box-shadow: inset 0 0 0 1px rgba(94, 234, 212, 0.14);
}

.frame:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.variants {
  display: inline-flex;
  gap: 2px;
}

.variants i {
  display: inline-grid;
  place-items: center;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 1px solid #37516e;
  color: #6984a0;
  font-style: normal;
  font-size: 8px;
  line-height: 1;
}

.variants i.seen {
  border-color: #2dd4bf;
  background: rgba(45, 212, 191, 0.2);
  color: #99f6e4;
}

.now {
  margin-top: 6px;
  padding: 7px 8px;
  border-radius: 10px;
  border: 1px solid #1e3b53;
  background: rgba(9, 25, 43, 0.82);
}

.contrast-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
}

.contrast {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #2c4962;
  background: #0c1d30;
  color: #a9bdd3;
  font-size: 11px;
  cursor: pointer;
}

.contrast.active {
  border-color: #38bdf8;
  background: #103248;
  color: #e0f2fe;
  font-weight: 650;
}

.contrast:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.variant-note {
  margin-left: auto;
  color: #69829d;
  font-size: 9.5px;
  letter-spacing: 0.04em;
}

.transport {
  display: flex;
  gap: 5px;
  margin-top: 7px;
}

.transport button {
  flex: 1;
  height: 28px;
  border-radius: 7px;
  border: 1px solid #2c4962;
  background: #0d2035;
  color: #b9cfe5;
  font-size: 10.5px;
  cursor: pointer;
}

.transport button.play {
  border-color: #1b7b83;
  color: #99f6e4;
  background: #0e3039;
}

.transport button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.layers {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 10px;
  margin-top: 7px;
}

.layer {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #c2d4e7;
  font-size: 10.5px;
}

.layer small {
  color: #7b93ac;
  font-size: 9.5px;
}

.swatch {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.18);
}

.layers p {
  flex-basis: 100%;
}

.working {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 8px 9px;
  border-radius: 8px;
  background: rgba(14, 116, 144, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.25);
  color: #bae6fd;
  font-size: 11px;
}

.spinner {
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  border: 2px solid rgba(125, 211, 252, 0.25);
  border-top-color: #7dd3fc;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.success,
.edit-note {
  margin-top: 10px;
  padding: 8px 9px;
  border-radius: 8px;
  border: 1px solid rgba(52, 211, 153, 0.3);
  background: rgba(16, 185, 129, 0.1);
  color: #d1fae5;
  font-size: 11px;
  line-height: 1.5;
}

.success strong,
.edit-note strong {
  display: block;
  margin-bottom: 2px;
  color: #a7f3d0;
  font-size: 12px;
}

.success p,
.edit-note p {
  margin: 0 0 7px;
  color: #a7c5bd;
  font-size: 10.5px;
}

.edit-note {
  border-color: rgba(251, 191, 36, 0.34);
  background: rgba(180, 120, 20, 0.12);
  color: #fde68a;
}

.edit-note strong {
  color: #fde68a;
}

.edit-note p {
  color: #d9c89e;
}

.edit-note p b {
  color: #fef3c7;
}

code {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.3);
  color: #fef3c7;
  font-family: Consolas, 'SFMono-Regular', monospace;
  font-size: 10px;
}

.btn {
  min-height: 30px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid #2e4a63;
  background: #11263d;
  color: #cfe1f3;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.btn:hover:not(:disabled) {
  border-color: #38bdf8;
  color: #f8fafc;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.primary {
  border-color: #2dd4bf;
  background: linear-gradient(180deg, #5eead4, #2dd4bf);
  color: #073b3a;
}

.btn.primary:hover:not(:disabled) {
  background: linear-gradient(180deg, #99f6e4, #5eead4);
  color: #042f2e;
}

.btn.ghost {
  background: transparent;
  border-color: transparent;
  color: #94a9c2;
}

.btn.edit {
  width: 100%;
  margin-top: 10px;
  border-color: rgba(45, 212, 191, 0.38);
  color: #99f6e4;
  background: rgba(15, 118, 110, 0.16);
}

.edit-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}

.edit-actions .btn {
  flex: 1;
}

.complete-block {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid #1a3048;
}

.complete-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  color: #e2e8f0;
  font-size: 12px;
}

.complete-head span {
  color: #5eead4;
  font-size: 10px;
  letter-spacing: 0.04em;
}

.complete-hint {
  margin: 4px 0 8px;
  color: #9bb2cb;
  font-size: 10.5px;
  line-height: 1.5;
}

.complete-hint b {
  color: #ccfbf1;
}

.complete-row {
  display: flex;
  gap: 6px;
}

.complete-row .btn.complete {
  flex: 1;
  min-height: 36px;
  font-size: 12px;
  font-weight: 700;
}
</style>
