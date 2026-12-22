import { longRoadOriginal } from "./drawings";

export const title = "How agents share the road";

export const description =
  "Coordinate several coding agents with Zinn. Tasks, columns, claims, dependencies, waits, hooks and blame, explained as a road that every agent shares.";

export const introduction =
  "Zinn is the road, not the driver. It does not run your agents. They travel on it, read the signs and decide for themselves. The signs show what is taken, what is closed and what comes first, but a road sign stops nobody.";

/** A crop of the long road as a 1200 by 630 PNG */
export const socialImage = {
  url: longRoadOriginal.replace(
    "/image/upload/",
    "/image/upload/c_crop,x_0,y_20,w_1720,h_903/c_scale,w_1200,h_630/f_png/",
  ),
  alt: "Skeletal figures carry jars along a road, past pillars, an oil lamp, a barred gate and a bridge. One jar is red.",
};
