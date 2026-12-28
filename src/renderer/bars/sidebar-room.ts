// The sidebar, opened and closed with ⌘B, and in a window with no room for it (a narrow one, or large text): beside the
// chat and the open side pane it steps aside, and is back with the room. Asked for there, it takes the pane's place. The
// details (mods-host.ts) step aside before it does; asked for where only one of the two has room, they take its place.

const SIDEBAR = 256;
const CHAT = 320;
const PANE = 366;
const DETAILS = 240;

/** Whether the sidebar has room in a window this wide. `details`: they were asked for, so they come before it */
export const sidebarFits = (window: number, pane: boolean, details: boolean): boolean => window >= SIDEBAR + CHAT + (pane ? PANE : details ? DETAILS : 0);

export interface SidebarRoomDeps {
  shell: HTMLElement;
  hidePane(): void;
  /** The sidebar opens or closes: the native browser view follows */
  moved(): void;
}

export function createSidebarRoom({ shell, hidePane, moved }: SidebarRoomDeps) {
  /** What the user chose, kept; what is shown also asks whether there is room */
  let open = true;
  let details = false;
  const shown = (): boolean => !shell.classList.contains('sidebar-collapsed');
  const fits = (): boolean => sidebarFits(window.innerWidth, !shell.classList.contains('pane-hidden') && !shell.classList.contains('page-open'), details);

  function apply(): void {
    if (details && sidebarFits(window.innerWidth, false, true)) details = false;
    const show = open && fits();
    if (show === shown()) return;
    shell.classList.toggle('sidebar-collapsed', !show);
    moved();
  }

  function toggle(): void {
    open = !shown();
    try {
      localStorage.setItem('sidebar', open ? 'open' : 'collapsed');
    } catch {
      /* ignore */
    }
    details = false;
    if (open && !fits()) hidePane();
    apply();
  }

  window.addEventListener('resize', apply);
  // The pane opens and closes, and a page covers it
  new MutationObserver(apply).observe(shell, { attributes: true, attributeFilter: ['class'] });

  return {
    toggle,
    /** As it was left (the caller's try/catch covers a storage that throws) */
    restore(): void {
      open = localStorage.getItem('sidebar') !== 'collapsed';
      apply();
    },
    expand(): void {
      if (!shown()) toggle();
    },
    /** The details were asked for and have no room, or were closed */
    makeRoom(asked: boolean): void {
      if (asked) hidePane();
      details = asked;
      apply();
    },
  };
}
