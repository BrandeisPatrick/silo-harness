// Files dropped on the window: images are attached to the message, every other file puts its path into the chat bar.

import type { AddResult, ImageInput } from './attachments.js';
import { imageType } from './attachments.js';

export interface DropFilesDeps {
  /** The chat bar, which shows that it takes the files */
  bar: HTMLElement;
  /** The path of a dropped file; throws or '' for one without */
  pathOf(file: File): string;
  /** The chat bar is not on screen under a page */
  covered(): boolean;
  attachImages(images: ImageInput[]): Promise<AddResult>;
  insert(text: string): void;
  focus(): void;
}

export function setupDropFiles({ bar, pathOf, covered, attachImages, insert, focus }: DropFilesDeps): void {
  document.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    bar.classList.add('dragging');
  });
  document.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) bar.classList.remove('dragging');
  });
  document.addEventListener('drop', (e) => {
    bar.classList.remove('dragging');
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    e.preventDefault();
    if (covered()) return;
    const images = [...files].filter((f) => imageType(f) !== '');
    if (images.length) {
      void attachImages(images.map((f) => ({ blob: f, name: f.name || 'Image' })));
      focus();
    }
    const paths = [...files]
      .filter((f) => imageType(f) === '')
      .map((f) => {
        try {
          return pathOf(f);
        } catch {
          return '';
        }
      })
      .filter(Boolean)
      .map((p) => (/\s/.test(p) ? `"${p}"` : p));
    if (paths.length) insert(paths.join(' ') + ' ');
  });
}
