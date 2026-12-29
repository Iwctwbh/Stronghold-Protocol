// The parent process owns the disk archive and private receipts, including for version-hosted matches.
import { mergeArchive } from '../shared/archive.js';
import { recoveryWriter } from './recovery.js';

export function openRoomArchive(lobby, room, ctx, seats, versioned) {
  const { code, version } = room;
  const matchNo = room.matchCount + 1;
  const options = { liveRoom: true, playerDecisionTimeScale: lobby.opts.playerDecisionTimeScale };
  // The match is synchronous. Let server.close() drain these writes after the network closes.
  function track(work) {
    if (!work?.then) return work;
    lobby.pendingArchives.add(work);
    const done = () => lobby.pendingArchives.delete(work);
    work.then(done, done);
    return work;
  }
  const publish = snapshot => track(lobby.journalSink?.({ ...snapshot, roomCode: code }));
  if (lobby.journalSink) options.publishJournal = publish;
  if (room.modded || room.content?.plugins?.length) return options;

  const writer = recoveryWriter(room, seats, (id, receipt) => {
    if (ctx.live && room.matchCtx === ctx) {
      lobby.sendToPlayer(room, id, { ...receipt, code, version, matchNo });
    }
  }, lobby.log, lobby.opts.customMounts);
  options.saveRound = value => track(writer.save(value));
  if (room.recovery) {
    options.resumeBytes = room.recovery.bytes;
    options.resumeBoundary = room.recovery.boundary;
  }

  // The host can stop before publishing the final journal. Keep only the projected incremental frames
  // in this buffer. The writer's receipts must never enter it or be broadcast to other members.
  let parts = versioned && lobby.journalSink ? [] : null;
  ctx.archive = {
    resend: writer.resend,
    inherit: writer.inherit,
    record(log) {
      if (!parts || log?.schema !== 'stronghold-match-operations-v2') return;
      parts.push({ log });
      if (parts.length >= 64) parts = [{ log: mergeArchive(parts).log }];
    },
    close(reason) {
      writer.close();
      if (!versioned || !/^version-/.test(reason)) return;
      lobby.broadcastRoom(room, { t: 'm.archive', reason });
      if (parts?.length) {
        const { log } = mergeArchive([...parts, { reason }]);
        if (log) void publish(log);
      }
      parts = null;
    },
  };
  return options;
}
