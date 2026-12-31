import type { Translate } from './i18n';
import { cardHead, iconSvg } from './trek-objects';


// Only an admin can let Fieldnotes read from another website, in TREK's own settings. This says which site is still waiting, as a
// card in place of a picture and in a line beside a card, with what the reader can do about it: `admin` may open those settings,
// after a word on what that does, and `edit` may ask a page again.
export type BlockedText = { t: Translate; admin: boolean; edit: boolean; allow: (host: string) => void;
  retry: (address: string, picture: boolean, notice: HTMLElement) => void };
let page: BlockedText = { t: (en) => en, admin: false, edit: false, allow: () => {}, retry: () => {} };
export function setBlockedText(text: BlockedText) { page = text; }

export const notAllowed = (t: Translate, site: string) => t('{site} is not allowed yet', '还没有允许读取 {site}', { site });

export function blockedNotice(doc: Document, host: string, address: string, picture = false) {
  const { t } = page;
  const says = (text: string, className = '') => Object.assign(doc.createElement('span'), { className, textContent: text });
  const title = notAllowed(t, host);
  const button = (label: string, run?: () => void) => {
    const made = Object.assign(doc.createElement('button'), { type: 'button', textContent: label });
    if (run) made.addEventListener('click', run);
    return made;
  };
  const notice = says('', 'fn-blocked'); const actions = says('', 'fn-trek-facts');
  actions.append(page.admin ? button(t('Allow…', '去允许'), () => page.allow(host))
      : says(t('Ask an admin to allow it', '请管理员允许')));
  if (picture || page.edit) actions.append(button(t('Retry', '重试'), () => page.retry(address, picture, notice)));
  // Only the editor shows this one, and carries it out on the text (see `leaveUnloaded`).
  const leave = button(t('Don’t Load', '不加载')); leave.dataset.unload = address; actions.append(leave);
  if (picture) {
    notice.classList.add('fn-trek'); notice.innerHTML = `<span class="fn-trek-main">${cardHead(iconSvg('image'), title, '')}</span>`;
    notice.querySelector('.fn-trek-text')!.append(actions);
  } else notice.append(says(title), actions);
  return notice;
}
