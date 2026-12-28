/**
 * A station's name never breaks inside a word: it gets smaller instead. The stylesheet judges the size from the
 * number of letters (--long), which wide letters and large text can beat; what still sticks out is made smaller
 * here, by measuring. A name that fits is left as the stylesheet has it.
 */
export function fitNames(root: ParentNode): void {
  for (const name of root.querySelectorAll<HTMLElement>(".sign h1, .sign h2 button > span, .dest")) {
    if (name.style.fontSize) name.style.fontSize = "";
    // A few steps: a smaller size can change what the rest of the line leaves over.
    for (let step = 0; step < 4 && name.clientWidth > 0 && name.scrollWidth > name.clientWidth; step++) {
      const size = parseFloat(getComputedStyle(name).fontSize);
      name.style.fontSize = `${Math.floor(((size * name.clientWidth) / name.scrollWidth) * 4) / 4}px`;
    }
  }
}
