import { restoreFocus, trapTab } from './modal-focus';

interface ModalOptions {
  id: string;
  title: string;
  opener: Element | null;
  width: string;
  maxHeight: string;
  canClose?: () => boolean;
}

/** Build the panel contents in dialog before calling show to move focus inside. */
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

  // Escape is bound on the document (focus may still sit on the toolbar button), so every
  // teardown path must unbind it — a detached panel's listener would otherwise keep firing.
  const onKeydown = (e: KeyboardEvent): void => {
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
