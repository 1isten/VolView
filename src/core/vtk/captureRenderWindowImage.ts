/**
 * Captures a render window's canvas after drawing it within this task.
 *
 * Since the once-per-frame render pipeline (upstream 2291c735) a view no longer
 * draws through `renderWindow.render()`: that only requests a render, and the
 * request runs on requestAnimationFrame, which never fires while the viewer sits
 * in a hidden iframe (the Modules tab). `captureImages()` arms a capture that
 * resolves on the next traversal, so arm it first and then draw this window's
 * GL view; awaiting the capture then yields this frame's pixels.
 */
export async function captureRenderWindowImage(renderWindow: any) {
  if (!renderWindow?.captureImages) return null;

  const captured = renderWindow.captureImages()[0];
  const glView = renderWindow.getViews?.()?.[0];
  if (glView?.traverseAllPasses) {
    glView.traverseAllPasses();
  } else {
    renderWindow.render?.();
  }

  return (await captured) ?? null;
}
