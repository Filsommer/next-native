/** What next-native knows about a newer version of the app (docs/guides/updates.md). */
export type UpdateState =
  /** the app runs the newest deployment it knows of */
  | 'none'
  /** a newer deployment is being downloaded in the background */
  | 'downloading'
  /** a newer deployment is on the device: `apply()` switches to it now (the screen is rebuilt from it); else it is used
   *  at the next cold launch, or a return after `updates.resumeMinutes` with nothing typed on the screen */
  | 'ready'
  /** the app cannot go on with the deployment it runs: the deployment is marked required (`reason: 'required'`), or the
   *  server no longer serves this version while the screen holds the user's input (`reason: 'gone'`) */
  | 'required'
  /** this binary is too old (below `updates.minimumBuild`, past `graceWeeks`, or the server's code needs newer native
   *  code): only a store update helps; `storeUrl` is its page */
  | 'store';

/** The cases an app can draw itself (`useUpdates({ handle })`): the built-in UI of each one it handles stays hidden. */
export type UpdateCase = 'ready' | 'required' | 'store';

export interface Updates {
  state: UpdateState;
  /** why it is `required`; null otherwise */
  reason: 'required' | 'gone' | null;
  /** the newer deployment's id ('' when none) */
  deployment: string;
  /** the deployment the app runs ('' on the web) */
  current: string;
  /** the App Store / Play page (state `store`), else null */
  storeUrl: string | null;
}

export interface UseUpdatesOptions {
  /** the cases this component draws itself: while it is mounted the built-in banner (`ready`), blocking screen
   *  (`required`) or store alert (`store`) of those cases stay hidden */
  handle?: UpdateCase[];
}

export interface UpdatesControls {
  /** `ready` / `required`: switch to the newest deployment now (the user's choice: the screen is rebuilt from it, what
   *  it holds is lost); `store`: open the store page */
  apply(): void;
}
