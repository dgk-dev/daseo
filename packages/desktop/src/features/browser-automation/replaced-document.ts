// Daseo delta 191. Electron never settles executeJavaScript when the document the script ran in is
// replaced before it answered: a wait then sat out its whole time on a page where the condition was
// true, and a snapshot its 20 s limit. Every page script runs through here and ends with
// DocumentReplacedError instead. What only reads may ask the new document; what acts must not.

/** A result sent just before the old document went can still arrive after the new one's commit. */
export const REPLACED_DOCUMENT_GRACE_MS = 250;

export class DocumentReplacedError extends Error {
  public constructor(
    public readonly url: string,
    /** Whose document it was. */
    public readonly owner: "page" | "frame" = "page",
  ) {
    super(`The ${owner} went to another document before the script answered.`);
    this.name = "DocumentReplacedError";
  }
}

interface FrameIdentity {
  readonly frameTreeNodeId?: number;
  readonly processId?: number;
  readonly routingId?: number;
}

/** The part of a WebContents that tells which of its frames took a new document. */
export interface DocumentSource {
  readonly mainFrame: { readonly framesInSubtree?: readonly FrameIdentity[] };
  /** Cross-document commits of the main frame only. */
  addListener?(event: "did-navigate", listener: (event: unknown, url: string) => void): unknown;
  addListener?(
    event: "did-frame-navigate",
    listener: (
      event: unknown,
      url: string,
      httpResponseCode: number,
      httpStatusText: string,
      isMainFrame: boolean,
      frameProcessId: number,
      frameRoutingId: number,
    ) => void,
  ): unknown;
}

interface RunningScript {
  /** Electron's frameTreeNodeId; null for the main frame. */
  frameId: number | null;
  replaced(url: string, owner: "page" | "frame"): void;
}

/** One listener per tab, however many scripts run in it. */
class TabDocuments {
  public readonly running = new Set<RunningScript>();
  /** How many documents the main frame has committed since the tab was first seen. */
  public commits = 0;

  public constructor(source: DocumentSource) {
    source.addListener?.("did-navigate", (_event, url) => {
      this.commits += 1;
      // The frames of the old document went with it.
      for (const script of this.running) {
        script.replaced(url, script.frameId === null ? "page" : "frame");
      }
    });
    source.addListener?.(
      "did-frame-navigate",
      (_event, url, _code, _status, isMainFrame, processId, routingId) => {
        if (isMainFrame || this.running.size === 0) return;
        const frameId = findFrameId(source, processId, routingId);
        if (frameId === undefined) return;
        for (const script of this.running) {
          if (script.frameId === frameId) script.replaced(url, "frame");
        }
      },
    );
  }
}

function findFrameId(
  source: DocumentSource,
  processId: number,
  routingId: number,
): number | undefined {
  try {
    return source.mainFrame.framesInSubtree?.find(
      (frame) => frame.processId === processId && frame.routingId === routingId,
    )?.frameTreeNodeId;
  } catch {
    // Electron throws on the frames of a tab whose process ended.
    return undefined;
  }
}

const documentsBySource = new WeakMap<DocumentSource, TabDocuments>();

function documentsOf(source: DocumentSource): TabDocuments {
  let documents = documentsBySource.get(source);
  if (!documents) {
    documents = new TabDocuments(source);
    documentsBySource.set(source, documents);
  }
  return documents;
}

/** Changes whenever the tab's main frame commits another document. */
export function documentNumber(source: DocumentSource): number {
  return documentsOf(source).commits;
}

/**
 * Runs a page script and rejects with DocumentReplacedError when its document was replaced and no
 * answer came within the grace. The script itself is started once, whatever happens.
 */
export async function runInDocument<T>(
  source: DocumentSource,
  start: () => Promise<T>,
  frameId: number | null = null,
): Promise<T> {
  const { running } = documentsOf(source);
  let grace: ReturnType<typeof setTimeout> | undefined;
  let markReplaced: RunningScript["replaced"] = () => {};
  const lost = new Promise<never>((_, reject) => {
    markReplaced = (url, owner) => {
      grace ??= setTimeout(
        () => reject(new DocumentReplacedError(url, owner)),
        REPLACED_DOCUMENT_GRACE_MS,
      );
    };
  });
  const script: RunningScript = { frameId, replaced: markReplaced };
  // Before the start: a commit already under way can come at any moment after it.
  running.add(script);
  try {
    return await Promise.race([start(), lost]);
  } finally {
    clearTimeout(grace);
    running.delete(script);
  }
}

/** For questions that change nothing in the page: asks the new document once. */
export async function askAgainWhenReplaced<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof DocumentReplacedError)) throw error;
    return ask();
  }
}
