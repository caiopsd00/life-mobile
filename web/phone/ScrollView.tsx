import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { FlatListProps, LayoutRectangle, NativeScrollEvent, ScrollViewInstance, ScrollViewProps, SectionListProps } from 'react-native';
import { FlatList as WebFlatList, ScrollView as WebScrollView, SectionList as WebSectionList } from 'react-native-web';

/** How long without moving until a scroll of the wheel, which has no end of its own, is over. */
const settled = 140;

/** A piece of the content and how far from the top of the screen it is. */
type Anchor = { child: Element; top: number };
/** The first piece in sight, from `first` on. */
function anchorOf(node: HTMLElement, first: number): Anchor | undefined {
  const { top } = node.getBoundingClientRect();
  for (const child of [...node.firstElementChild!.children].slice(first)) {
    const at = child.getBoundingClientRect();
    if (at.bottom > top + 1) return { child, top: at.top - top };
  }
}

/** Where the library keeps the `onLayout` of a view. */
const layoutOf = '__reactLayoutHandler';
type Told = HTMLElement & { [layoutOf]?: (event: { nativeEvent: { layout: LayoutRectangle } }) => void };
/**
 * Tells each piece of the content where it went. On the phone `onLayout` comes also when a view only changed place, pushed by
 * another one; in the library, only when it changed size.
 */
function tellPlaces(content: HTMLElement, places: WeakMap<Element, number>) {
  for (const child of content.children as HTMLCollectionOf<Told>) {
    const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = child;
    if (places.get(child) === y) continue;
    places.set(child, y);
    child[layoutOf]?.({ nativeEvent: { layout: { x, y, width, height } } });
  }
}

/**
 * The scroll of the phone for a mouse, a trackpad and the scrollbar: it tells when the user begins and stops moving it, opens at
 * `contentOffset` and keeps what is on screen in place while something comes in above it.
 */
export function ScrollView({ ref, contentOffset, onScrollBeginDrag, onScrollEndDrag, maintainVisibleContentPosition, onContentSizeChange, ...props }: ScrollViewProps & { ref?: Ref<ScrollViewInstance> }) {
  const scroller = useRef<ScrollViewInstance>(null);
  useImperativeHandle(ref, () => scroller.current!, []);
  const element = () => scroller.current?.getScrollableNode() as unknown as HTMLElement | undefined;
  const latest = useRef({ onScrollBeginDrag, onScrollEndDrag, onContentSizeChange });
  latest.current = { onScrollBeginDrag, onScrollEndDrag, onContentSizeChange };

  const first = maintainVisibleContentPosition?.minIndexForVisible;
  const held = useRef(first);
  const anchor = useRef<Anchor>(undefined);
  const drawn = element();
  // As it is right before the change that is being drawn. What was there before it had to hold anything can go.
  anchor.current = drawn && first !== undefined && held.current !== undefined ? anchorOf(drawn, first) : undefined;
  held.current = first;
  const keepInPlace = () => {
    const node = element();
    if (!node || held.current === undefined) return;
    const { child, top } = anchor.current ?? {};
    const moved = child?.isConnected ? child.getBoundingClientRect().top - node.getBoundingClientRect().top - top! : 0;
    if (Math.abs(moved) >= 1) node.scrollTop += moved;
    anchor.current = anchorOf(node, held.current);
  };
  useLayoutEffect(keepInPlace);

  useEffect(() => {
    const node = element()!;
    if (contentOffset) { node.scrollLeft = contentOffset.x; node.scrollTop = contentOffset.y; }
    let moving = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const event = () => ({ nativeEvent: { contentOffset: { x: node.scrollLeft, y: node.scrollTop }, velocity: { x: 0, y: 0 } } as NativeScrollEvent }) as Parameters<NonNullable<ScrollViewProps['onScrollEndDrag']>>[0];
    const stop = () => { moving = false; latest.current.onScrollEndDrag?.(event()); };
    const begin = () => {
      if (!moving) { moving = true; latest.current.onScrollBeginDrag?.(event()); }
      clearTimeout(timer);
      timer = setTimeout(stop, settled);
    };
    const wheel = ({ deltaX, deltaY, shiftKey }: WheelEvent) => {
      // A scroll that goes to the other axis belongs to the list inside, or to the one around.
      const sideways = shiftKey || Math.abs(deltaX) > Math.abs(deltaY);
      if (sideways === !!props.horizontal) begin();
    };
    // A wheel of numbers goes one at a time, however far the mouse says it turned.
    const { snapToInterval: row } = props;
    let turned = 0;
    const turn = (event: WheelEvent) => {
      event.preventDefault();
      turned += event.deltaY;
      if (Math.abs(turned) < Math.min(row!, 40)) return;
      begin();
      node.scrollTop = (Math.round(node.scrollTop / row!) + Math.sign(turned)) * row!;
      turned = 0;
    };
    // On the scrollbar itself, not on what is inside.
    const press = ({ target }: PointerEvent) => { if (target === node) begin(); };
    const scroll = () => {
      if (moving) begin();
      if (held.current !== undefined) anchor.current = anchorOf(node, held.current);
    };
    const content = node.firstElementChild as HTMLElement;
    const places = new WeakMap<Element, number>();
    const resized = new ResizeObserver(() => {
      keepInPlace();
      if (held.current !== undefined) tellPlaces(content, places);
      latest.current.onContentSizeChange?.(content.offsetWidth, content.offsetHeight);
    });
    if (row) node.addEventListener('wheel', turn, { passive: false });
    else node.addEventListener('wheel', wheel, { passive: true });
    node.addEventListener('pointerdown', press);
    node.addEventListener('scroll', scroll, { passive: true });
    // With the space around the content, which the library itself leaves out.
    resized.observe(content, { box: 'border-box' });
    return () => {
      clearTimeout(timer);
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('wheel', turn);
      node.removeEventListener('pointerdown', press);
      node.removeEventListener('scroll', scroll);
      resized.disconnect();
    };
  }, []);
  // Some browsers hold what is on screen in a way of their own: here only this one works.
  return <WebScrollView ref={scroller} {...props} style={[props.style, first !== undefined && { overflowAnchor: 'none' } as object]} />;
}

/** The lists of the phone, over this scroll. */
const scroll = (props: ScrollViewProps) => <ScrollView {...props} />;
export const FlatList = <T,>(props: FlatListProps<T> & { ref?: Ref<WebFlatList<T>> }) => <WebFlatList renderScrollComponent={scroll} {...props} />;
export const SectionList = <T, S>(props: SectionListProps<T, S> & { ref?: Ref<WebSectionList<T, S>> }) => <WebSectionList renderScrollComponent={scroll} {...props} />;
