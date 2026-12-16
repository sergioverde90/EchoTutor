/**
 * `npm run prune-audio` — delete stored utterance audio older than
 * AUDIO_RETENTION_DAYS (default 30). The server also prunes on boot; this
 * exists for manual/cron use.
 */
import { loadConfig } from './config.ts';
import { pruneOldSessionAudio } from './archive.ts';

const config = loadConfig();
const removed = await pruneOldSessionAudio(config);
console.log(
  removed === 0
    ? `Nothing to prune (retention: ${config.audioRetentionDays} days, dir: ${config.sessionsDataDir}).`
    : `Removed ${removed} session-audio folder(s) older than ${config.audioRetentionDays} days.`,
);