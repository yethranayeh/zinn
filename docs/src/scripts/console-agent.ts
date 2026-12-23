// The repository doesn't include the picture, so there may be none
const pictures = import.meta.glob<string>("../images/homepage/console-agent.gif", {
  query: "?inline",
  import: "default",
});

/** Prints a walking agent in the browser console once the page has loaded. */
export function setupConsoleAgent() {
  window.addEventListener("load", async () => {
    for (const loadPicture of Object.values(pictures)) {
      // Firefox ignores a style of more than 10,000 characters
      console.log(
        "%c     ",
        `background: url("${await loadPicture()}") left top / contain no-repeat; font-size: 150px`,
      );
    }
  });
}
