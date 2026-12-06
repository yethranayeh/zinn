/**
 * The GUI typechecks without the DOM lib, so this one cast is the only browser surface.
 */
export type Rect = {
  left: number;
  top: number;
  width: number;
};

export type Cell = {
  getBoundingClientRect(): Rect;
  style: { display: string; borderLeft: string };
  hasAttribute(name: string): boolean;
};

export type StripNode = {
  clientWidth: number;
  children: ArrayLike<Cell>;
};

export type KeyNode = Cell;

type SurfaceNode = {
  parentElement?: SurfaceNode | null;
};

type Listener = () => void;
type ListenerOptions = boolean | { capture?: boolean };

const dom = globalThis as unknown as {
  innerWidth: number;
  innerHeight: number;
  addEventListener(type: string, listener: Listener, options?: ListenerOptions): void;
  removeEventListener(type: string, listener: Listener, options?: ListenerOptions): void;
  getComputedStyle(element: unknown): { backgroundColor: string };
  ResizeObserver: new (
    callback: (entries: Array<{ contentRect: { width: number } }>) => void,
  ) => {
    observe(element: unknown): void;
    disconnect(): void;
  };
};

export const viewportWidth = (): number => dom.innerWidth;

export const viewportHeight = (): number => dom.innerHeight;

export const isTransparent = (color: string): boolean =>
  color === "" ||
  color === "transparent" ||
  /rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(color);

/** The first opaque background on the node's ancestor chain, or `transparent`. */
export const surfaceColor = (node: unknown): string => {
  let element = node as SurfaceNode | null | undefined;

  while (element !== null && element !== undefined) {
    const color = dom.getComputedStyle(element).backgroundColor;
    if (!isTransparent(color)) {
      return color;
    }
    element = element.parentElement ?? null;
  }

  return "transparent";
};

export const observeWidth = (
  node: unknown,
  callback: (width: number) => void,
): (() => void) => {
  const observer = new dom.ResizeObserver((entries) => {
    const entry = entries[0];
    if (entry !== undefined) {
      callback(entry.contentRect.width);
    }
  });
  observer.observe(node);
  return () => observer.disconnect();
};

/** Close a floating card when the viewport moves: resize, or any scroll in capture. */
export const closeOnViewportChange = (close: () => void): (() => void) => {
  dom.addEventListener("resize", close);
  dom.addEventListener("scroll", close, true);
  return () => {
    dom.removeEventListener("resize", close);
    dom.removeEventListener("scroll", close, true);
  };
};
