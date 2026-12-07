import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import vtkRenderWindow from '@kitware/vtk.js/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from '@kitware/vtk.js/Rendering/Core/RenderWindowInteractor';
import vtkOpenGLRenderWindow from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow';
import { VtkRenderWindowParentContext } from '@/src/components/vtk/context';
import { VtkRenderWindowParentApi } from '@/src/types/vtk-types';
import { useVtkView } from '@/src/core/vtk/useVtkView';

// PMT-PATCH(render-interlock): a render that throws must not leave vtk's
// re-entrancy flag set, which would silently drop every later render. Lives in
// its own file so the patch does not touch upstream's useVtkView.spec.ts.

type View = ReturnType<typeof useVtkView>;

const createParent = () => {
  const renderWindow = vtkRenderWindow.newInstance();
  const renderWindowView = renderWindow.newAPISpecificView(
    'WebGL'
  ) as vtkOpenGLRenderWindow;
  renderWindow.addView(renderWindowView);
  return { renderWindow, renderWindowView };
};

function createThrowingParent(render: () => void) {
  const { renderWindow, renderWindowView } = createParent();
  const interactor = vtkRenderWindowInteractor.newInstance();
  renderWindow.setInteractor(interactor);

  return {
    parent: {
      renderWindow: {
        ...renderWindow,
        // the test decides when a parent render throws
        render: () => render(),
        getInteractor: () => interactor,
      },
      renderWindowView,
    } as unknown as VtkRenderWindowParentApi,
    interactor,
  };
}

function mountViewUnder(parent: VtkRenderWindowParentApi) {
  const holder: { view?: View } = {};
  const component = defineComponent({
    setup() {
      // no container: attaching one kicks off renders the test DOM cannot
      // service without a WebGL context
      holder.view = useVtkView(ref(null));
      return () => h('div');
    },
  });
  const wrapper = mount(component, {
    global: {
      provide: { [VtkRenderWindowParentContext as symbol]: parent },
    },
  });
  return { wrapper, view: holder.view! };
}

describe('useVtkView render failures', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('releases the render interlock and keeps going when a render throws', () => {
    const parentRender = vi.fn<() => void>();
    const { parent, interactor } = createThrowingParent(parentRender);
    // what vtk.js leaves behind after a traversal throws
    interactor.set({ inRender: true }, true);

    const { wrapper, view } = mountViewUnder(parent);
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    // sizing on mount renders the parent too; start counting from here
    parentRender.mockClear();
    parentRender.mockImplementationOnce(() => {
      throw new Error('scene traversal failed');
    });

    expect(() => view.requestRender({ immediate: true })).not.toThrow();
    expect(consoleError).toHaveBeenCalled();
    expect(interactor.get('inRender')).toEqual({ inRender: false });

    // the view can render again instead of staying frozen
    expect(() => view.requestRender({ immediate: true })).not.toThrow();
    expect(parentRender).toHaveBeenCalledTimes(2);

    consoleError.mockRestore();
    wrapper.unmount();
  });
});
