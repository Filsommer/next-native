// A files-only export borrows HEAD and a scratch index for repository reads.
// Keep this context local to those commands. Child processes in fixture apps
// must never inherit the export's working tree or the source checkout's Git dir.
export const repoGitEnv: NodeJS.ProcessEnv = process.env.NN_SNAPSHOT_GIT
  ? { ...process.env, ...JSON.parse(process.env.NN_SNAPSHOT_GIT) }
  : process.env;
