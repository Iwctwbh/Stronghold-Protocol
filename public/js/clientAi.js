// Optional co-op extensions. Keep the original page, renderer and its styles in charge of
// the game. A plain title or lobby needs none of the additional styles or replay UI.
import { t } from '../../shared/i18n.js';
import { attachBrowserBots } from './browserBots.js';
import { attachArchive } from './localArchive.js';
import { downloadJournal } from './ui/operationJournal.js';
import { ensureStyle } from './ui/aiStyle.js';
import { toast } from './ui/toasts.js';

export function loadArchiveViewer() {
  ensureStyle('/css/ai-archive.css');
  return import('./screens/archive.js');
}

export function installClientAi(net, store) {
  attachBrowserBots(net, store);
  attachArchive(net, () => toast(t('本地存档写入失败'), 'warn'));
  net.on('m.botOpsExport', ({ log }) => downloadJournal(log));
  // Warm the reader on room entry: local exports remain usable after a lost connection.
  let code = null;
  net.on('room.state', room => {
    if (room.mode === 'coop' && room.ai) ensureStyle('/css/ai-room.css');
    if (room.inMatch) ensureStyle('/css/ai-match.css');
    if (room.code === code) return;
    code = room.code;
    void loadArchiveViewer().catch(() => {});
  });
  net.on('room.closed', () => { code = null; });
  net.on('m.result', () => ensureStyle('/css/ai-match.css'));
}
