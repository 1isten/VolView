import { MaybeRef, onScopeDispose, unref, watchEffect } from 'vue';
import { vtkObject } from '@kitware/vtk.js/interfaces';
import vtkAbstractMapper from '@kitware/vtk.js/Rendering/Core/AbstractMapper';
import type {
  View,
  VtkObjectConstructor,
  vtkPropWithMapperProperty,
} from '@/src/core/vtk/types';
import { Maybe } from '@/src/types';
import { onVTKEvent } from '@/src/composables/onVTKEvent';

export interface UseVtkRepresentationParameters<Actor, Mapper> {
  view: View;
  data: MaybeRef<Maybe<vtkObject>>;
  vtkActorClass: VtkObjectConstructor<Actor>;
  vtkMapperClass: VtkObjectConstructor<Mapper>;
}

export function useVtkRepresentation<
  Actor extends vtkPropWithMapperProperty,
  Mapper extends vtkAbstractMapper,
  Property extends ReturnType<Actor['getProperty']>,
>({
  view,
  data: dataObject,
  vtkActorClass,
  vtkMapperClass,
}: UseVtkRepresentationParameters<Actor, Mapper>) {
  const actor = vtkActorClass.newInstance();
  const mapper = vtkMapperClass.newInstance();
  const property = actor.getProperty() as Property;

  actor.setMapper(mapper);

  // PMT-PATCH(released-image-input): a mapper that keeps a released image
  // hands vtk.js a stripped model, and both picking and rendering read its
  // extent (`model.extent is not iterable`). Detach instead of leaving a dead
  // reference in the scene. Upstream does not detach; drop this patch if it
  // starts to (compare useVtkRepresentation in upstream/main).
  const isReleased = (obj: Maybe<vtkObject>) =>
    !!obj && typeof obj.isDeleted === 'function' && obj.isDeleted();

  const detachInput = () => {
    if (mapper.isDeleted() || mapper.getInputData() == null) return;
    mapper.setInputData(null, 0);
  };

  watchEffect((onCleanup) => {
    const data = unref(dataObject);
    if (!data || isReleased(data)) return;

    const { renderer } = view;
    mapper.setInputData(data, 0);
    renderer.addActor(actor);
    view.requestRender();

    onCleanup(() => {
      renderer.removeActor(actor);
      detachInput(); // PMT-PATCH(released-image-input)
    });
  });

  [actor, mapper, property].forEach((obj: vtkObject) => {
    onVTKEvent(obj, 'onModified', () => {
      view.requestRender();
    });
  });

  onScopeDispose(() => {
    actor.delete();
    mapper.delete();
  });

  return { actor, mapper, property };
}
