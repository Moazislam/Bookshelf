export function pdfSelectionOffsets(range: Range, layer: Element | null) {
  if (!layer || range.startContainer.getRootNode() !== layer.getRootNode()) {
    return { pageText: "", start: 0, end: 0 };
  }

  const pageText = layer.textContent ?? "";
  const layerRange = layer.ownerDocument.createRange();
  layerRange.selectNodeContents(layer);

  // Range text uses the text layer's raw characters, including OCR newline nodes.
  const offsetAt = (node: Node, offset: number) => {
    const side = layerRange.comparePoint(node, offset);
    if (side < 0) return 0;
    if (side > 0) return pageText.length;

    const prefix = layerRange.cloneRange();
    prefix.setEnd(node, offset);
    return prefix.toString().length;
  };

  return {
    pageText,
    start: offsetAt(range.startContainer, range.startOffset),
    end: offsetAt(range.endContainer, range.endOffset),
  };
}
