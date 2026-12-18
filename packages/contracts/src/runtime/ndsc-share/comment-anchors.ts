export function isNdscShareCommentAnchor(comment: { id: string; elementId: string }): boolean {
  return comment.elementId === `ndsc-${comment.id}`;
}

export const NDSC_SHARE_COMMENT_ANCHOR_HELPERS = `
  var ndscShareAnchors = new Map();
  function setNdscShareAnchors(event){
    if (event.source !== window.parent) return;
    ndscShareAnchors.clear();
    var anchors = event.data.ndscShareAnchors;
    if (!event.data.enabled || !Array.isArray(anchors)) return;
    for (var anchor of anchors) {
      if (anchor && typeof anchor.elementId === 'string' && anchor.elementId.startsWith('ndsc-')
        && typeof anchor.selector === 'string' && anchor.selector.length <= 2048
        && !commentSelectorClaimsIdentity(anchor.selector)) {
        ndscShareAnchors.set(anchor.elementId, anchor.selector);
      }
    }
  }
  function ndscShareTarget(elementId, selector, locate){
    if (ndscShareAnchors.get(elementId) !== selector || !selector) return null;
    var matches;
    try { matches = document.querySelectorAll(selector); } catch (_) { return null; }
    if (matches.length !== 1) return null;
    var element = matches[0];
    if (element === document.body || !document.body.contains(element)) return null;
    var style = window.getComputedStyle(element);
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return null;
    var rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (locate) {
      try { element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (_) {}
      rect = element.getBoundingClientRect();
    }
    return {
      type: 'od:comment-target', elementId: elementId, selector: selector,
      label: element.localName, text: (element.textContent || '').trim().slice(0, 160),
      htmlHint: element.localName,
      position: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    };
  }
  function withNdscShareTargets(targets){
    if (!ndscShareAnchors.size) return targets;
    var combined = targets.filter(function(target){ return !ndscShareAnchors.has(target.elementId); });
    ndscShareAnchors.forEach(function(selector, elementId){
      var target = ndscShareTarget(elementId, selector, false);
      if (target) combined.push(target);
    });
    return combined;
  }
  function postNdscShareLocate(event){
    var data = event.data;
    if (event.source !== window.parent || !ndscShareAnchors.has(data.elementId)
      || !data.locate || typeof data.requestId !== 'string') return false;
    var target = ndscShareTarget(data.elementId, data.selector, true);
    window.parent.postMessage(target
      ? Object.assign({}, target, { type: 'od:comment-active-target-update', requestId: data.requestId })
      : { type: 'od:comment-location-missing', requestId: data.requestId }, '*');
    return true;
  }
`;
