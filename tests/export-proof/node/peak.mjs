// Names each sandbox's scope so its cgroup's memory.peak can be read while it runs.
import { readFileSync } from 'node:fs';
export function peakWatcher() {
  const peaks = {};
  let next = 0;
  const uid = process.getuid();
  return {
    peaks: () => peaks,
    run: (inner) => async (command, options) => {
      const unit = `prdm-proof-node-${process.pid}-${(next += 1)}`;
      const at = command.indexOf('--collect') + 1;
      const kind = command.some((a) => a.endsWith('driver.cjs')) ? 'video' : command.some((a) => a.startsWith('--print-to-pdf')) ? 'pdf' : command.includes('--dump-dom') || command.some((a) => a.includes('dom.html')) ? 'dom' : 'png';
      const poll = setInterval(() => {
        try {
          const value = Number(readFileSync(`/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/${unit}.scope/memory.peak`, 'utf8'));
          peaks[kind] = Math.max(peaks[kind] ?? 0, value);
        } catch {
          // Not there yet, or already gone.
        }
      }, 5);
      try {
        return await inner([...command.slice(0, at), `--unit=${unit}`, ...command.slice(at)], options);
      } finally {
        clearInterval(poll);
      }
    },
  };
}
