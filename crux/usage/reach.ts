// What a probe on `reach SELECTOR` is counted by (crux#770): nerdUsage.reach, which usage.ts's start hands each selector. A
// script of its own, the second line of nerd-usage.js, as few lists have a `reach` and every home page has a limit of its
// size: the crate leaves it out where the list has none (crux#789). usage.ts says how it is built; what follows is what a
// change here must keep.
//
// - It goes off as the foot of what its selector first matches comes up into view. The page is left as it is: a mark put
//   in at the foot would be in the way of its :last-child, its gaps and what renders it. The element is watched whole, by
//   a view with no top, all of it being in that as its foot is above the view's; so a tall one isn't read before its foot,
//   and a foot jumped past, above the view, isn't one seen.
// - What is in view at the first look counts only where nothing the element is in is scrolled: a link to its last
//   paragraph, or Back, opens a page there. The first look is once the page is shown and has loaded, as by then Chrome
//   has gone to where the address or Back says, and the pictures over the foot have their height.
// - Where CSS scrolls smoothly, the page glides there after it has loaded: what comes into view on a page opened at an
//   element of it (:target) and scrolled itself, counts only once its first scroll has ended.
// - A page may draw what is read later, or another in its place, so each change of its elements looks for it again.

/** The view a foot is watched by: no top, and a pixel more at its sides and foot, as a page's height is rounded. */
const VIEW = "1e7px 1px 1px";

/** Whether anything a node is in, as the page is drawn, is scrolled down. */
const scrolled = (node: any): boolean => !!node && (node.scrollTop > 0 || scrolled(node.assignedSlot || node.parentNode || node.host));

/** The page's own first scroll has ended, or the browser tells no such end. An element's isn't told here: one in a shadow
 * root is told to no one outside it, so that waiting for it would never end. */
let still = !("onscrollend" in document);

/** Has `read` told as the foot of the first match comes up into view, from when the page is shown and has loaded. */
function reach(selector: string, read: (at: Element) => void) {
  let at: Element | null | undefined, looked: Element | undefined;
  const look = new IntersectionObserver((seen) => {
    const { target, intersectionRatio, boundingClientRect } = seen.pop()!;
    if (intersectionRatio == 1 && boundingClientRect.bottom >= 0 && (target == looked ? still || !scrollY || !document.querySelector(":target") : !scrolled(target))) read(target);
    looked = target;
  }, { rootMargin: VIEW, scrollMargin: VIEW, threshold: 1 });
  // Nothing is looked for while the page is hidden or loading: each of these ends in a call of this.
  const find = () => {
    if (document.visibilityState == "hidden" || (document as { prerendering?: boolean }).prerendering || document.readyState != "complete") return;
    const found = document.querySelector(selector);
    if (found == at) return;
    look.disconnect();
    if ((at = found)) look.observe(at);
  };
  new MutationObserver(find).observe(document, { childList: true, subtree: true });
  addEventListener("load", find);
  addEventListener("scrollend", () => (still = true));
  document.addEventListener("prerenderingchange", find);
  document.addEventListener("visibilitychange", find);
  find();
}

window.nerdUsage.reach = reach;

export {};
