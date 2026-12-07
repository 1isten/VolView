import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, shallowRef } from 'vue';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import type { vtkObject } from '@kitware/vtk.js/interfaces';
import { useVtkRepresentation } from '@/src/core/vtk/useVtkRepresentation';
import type { View } from '@/src/core/vtk/types';
import { Maybe } from '@/src/types';

const createView = () => {
  const renderer = { addActor: vi.fn(), removeActor: vi.fn() };
  return {
    renderer,
    view: { renderer, requestRender: vi.fn() } as unknown as View,
  };
};

const seatImage = () => {
  const image = vtkImageData.newInstance();
  image.setDimensions(2, 2, 2);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents: 1,
      values: new Uint8Array(8),
    })
  );
  return image;
};

const mountRep = (view: View, data: Maybe<vtkObject>) => {
  const dataRef = shallowRef<Maybe<vtkObject>>(data);
  const activeScope = effectScope(true);
  const rep = activeScope.run(() =>
    useVtkRepresentation({
      view,
      data: dataRef,
      vtkActorClass: vtkImageSlice,
      vtkMapperClass: vtkImageMapper,
    })
  )!;
  return { rep, dataRef, stop: () => activeScope.stop() };
};

describe('useVtkRepresentation image lifetime', () => {
  it('detaches its mapper when the image goes away', async () => {
    const { view, renderer } = createView();
    const image = seatImage();
    const { rep, dataRef, stop } = mountRep(view, image);
    await nextTick();

    expect(rep.mapper.getInputData()).toBe(image);
    expect(renderer.addActor).toHaveBeenCalledWith(rep.actor);

    dataRef.value = null;
    await nextTick();

    // a mapper left holding a released image is what makes vtk.js throw
    expect(rep.mapper.getInputData()).toBeNull();
    expect(renderer.removeActor).toHaveBeenCalledWith(rep.actor);
    stop();
  });

  it('never attaches an image that was already released', async () => {
    const { view, renderer } = createView();
    const image = seatImage();
    image.delete();

    const { rep, stop } = mountRep(view, image);
    await nextTick();

    expect(rep.mapper.getInputData()).toBeNull();
    expect(renderer.addActor).not.toHaveBeenCalled();
    stop();
  });
});
