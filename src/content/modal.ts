import { restoreFocus, trapTab } from './modal-focus';

interface ModalOptions {
  id: string;
  title: string;
  /** A line under the heading, which also becomes the dialog's accessible description. */
  note?: { id: string; text: string; color: string };
  opener: Element | null;
  width: string;
  maxHeight: string;
  canClose?: () => boolean;
}

/**
 * A modal with its heading in place. Build the rest of the panel in dialog before calling show,
 * which moves focus inside.
 */
export function createModal(doc: Document, options: ModalOptions) {
  const backdrop = doc.createElement('div');
  backdrop.id = options.id;
  Object.assign(backdrop.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '2147483647',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0, 0, 0, 0.5)',
    fontFamily: 'inherit',
  });

  const dialog = doc.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', options.title);
  dialog.tabIndex = -1;
  Object.assign(dialog.style, {
    display: 'flex',
    flexDirection: 'column',
    width: options.width,
    maxHeight: options.maxHeight,
    background: '#ffffff',
    color: '#111111',
    borderRadius: '12px',
    boxShadow: '0 12px 40px rgba(0, 0, 0, 0.35)',
    overflow: 'hidden',
  });
  backdrop.appendChild(dialog);

  const header = doc.createElement('div');
  Object.assign(header.style, { padding: '16px 20px', borderBottom: '1px solid #e5e5e5' });
  const heading = doc.createElement('h2');
  heading.textContent = options.title;
  Object.assign(heading.style, { margin: '0', fontSize: '16px', fontWeight: '600' });
  header.appendChild(heading);
  if (options.note) {
    const note = doc.createElement('p');
    note.id = options.note.id;
    note.textContent = options.note.text;
    Object.assign(note.style, { margin: '6px 0 0', fontSize: '13px', color: options.note.color });
    header.appendChild(note);
    dialog.setAttribute('aria-describedby', note.id);
  }
  dialog.appendChild(header);

  // Escape is bound on the document (focus may still sit on the toolbar button), so every
  // teardown path must unbind it — a detached panel's listener would otherwise keep firing.
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.key === 'Escape') close();
    else trapTab(dialog, e);
  };
  const close = (): void => {
    if (options.canClose && !options.canClose()) return;
    doc.removeEventListener('keydown', onKeydown);
    backdrop.remove();
    restoreFocus(options.opener);
  };
  doc.addEventListener('keydown', onKeydown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  const show = (): void => {
    doc.body.appendChild(backdrop);
    dialog.focus();
  };
  return { dialog, show, close };
}

// A checkbox that renders on any host. ChatGPT's CSS gives bare checkboxes `appearance: none`
// and a 0×0 box (measured live 2026-10-27), which left every row of the bulk panel with no visible
// control, so the native rendering and size are restored inline.
export function checkbox(doc: Document): HTMLInputElement {
  const box = doc.createElement('input');
  box.type = 'checkbox';
  Object.assign(box.style, {
    appearance: 'auto',
    display: 'inline-block',
    flex: '0 0 auto',
    width: '16px',
    height: '16px',
    margin: '0',
    accentColor: '#10a37f',
    cursor: 'pointer',
  });
  return box;
}

export function styledButton(doc: Document, label: string, variant: 'primary' | 'secondary'): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = label;
  Object.assign(button.style, {
    padding: '8px 16px',
    fontSize: '14px',
    fontFamily: 'inherit',
    borderRadius: '8px',
    cursor: 'pointer',
    border: variant === 'primary' ? 'none' : '1px solid #d0d0d0',
    color: variant === 'primary' ? '#ffffff' : '#111111',
    background: variant === 'primary' ? '#10a37f' : '#ffffff',
  });
  return button;
}
