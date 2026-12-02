(() => {
  function revealPath(
    nodes,
    {
      mark,
      allowText = () => false,
      includeSelf = false,
      message = "Capture refuses direct ancestor text",
    },
  ) {
    const ancestors = new Set();
    for (const element of nodes) {
      for (
        let node = includeSelf ? element : element.parentElement;
        node && node !== document.body;
        node = node.parentElement
      ) {
        if (
          [...node.childNodes].some(
            (child) =>
              child.nodeType === Node.TEXT_NODE && child.textContent.trim(),
          ) &&
          !allowText(node)
        ) {
          throw Error(message);
        }
        ancestors.add(node);
      }
    }
    for (const node of ancestors) mark(node);
  }

  function assertNoRenderedLeak(
    isAllowed,
    {
      includeUnrendered = false,
      message = "Capture mask has rendered leak",
    } = {},
  ) {
    for (const element of document.body.querySelectorAll("*")) {
      if (
        element instanceof HTMLElement &&
        !isAllowed(element) &&
        getComputedStyle(element).visibility !== "hidden" &&
        (includeUnrendered || element.getClientRects().length > 0)
      ) {
        throw Error(message);
      }
    }
  }

  globalThis.__trainerCaptureMask = Object.freeze({
    revealPath,
    assertNoRenderedLeak,
  });
})();
