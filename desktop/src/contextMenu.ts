import { clipboard, Menu, shell, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { canOpenExternally } from './policy';

/** Right-click menu with the basics people expect from a browser. */
export function attachContextMenu(wc: WebContents): void {
  wc.on('context-menu', (_event, p) => {
    const groups: MenuItemConstructorOptions[][] = [];

    if (p.misspelledWord) {
      groups.push([
        ...p.dictionarySuggestions.slice(0, 5).map((word) => ({ label: word, click: () => wc.replaceMisspelling(word) })),
        { label: 'Add to dictionary', click: () => void wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
      ]);
    }
    if (p.linkURL && canOpenExternally(p.linkURL)) {
      groups.push([
        { label: 'Open link in browser', click: () => void shell.openExternal(p.linkURL) },
        { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) },
      ]);
    }
    if (p.mediaType === 'image') {
      groups.push([
        { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) },
      ]);
    }
    if (p.isEditable) {
      groups.push([
        { role: 'cut', enabled: p.editFlags.canCut },
        { role: 'copy', enabled: p.editFlags.canCopy },
        { role: 'paste', enabled: p.editFlags.canPaste },
        { role: 'selectAll' },
      ]);
    } else if (p.selectionText.trim()) {
      groups.push([{ role: 'copy' }]);
    }

    if (!groups.length) return;
    Menu.buildFromTemplate(groups.flatMap((g, i) => (i ? [{ type: 'separator' as const }, ...g] : g))).popup();
  });
}
