import { describe, expect, it, vi } from "vitest";
import type { AgentAttachment, ForgeSearchItem } from "@getpaseo/protocol/messages";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
  WorkspaceComposerAttachment,
} from "@/attachments/types";
import {
  appendSubmittedUserMessage,
  removeSubmittedUserMessage,
  type StreamItem,
} from "@/types/stream";
import type { ComposerOutboxRecord } from "@/composer/outbox/store";
import {
  acceptMessageSubmission,
  beginMessageSubmission,
  rejectMessageSubmission,
  type MessageSubmissionRecord,
} from "@/composer/submission/model";
import {
  cancelComposerAgent,
  dispatchComposerAgentMessage,
  discardQueuedComposerMessage,
  editQueuedComposerMessage,
  findGithubItemByOption,
  isAttachmentSelectedForGithubItem,
  openComposerAttachment,
  pickAndPersistImages,
  queueComposerMessage,
  removeComposerAttachmentAtIndex,
  sendQueuedComposerMessageNow,
  toggleGithubAttachment,
  toggleGithubAttachmentFromPicker,
  type MessageSubmissionWriter,
  type AttachmentPersister,
  type ComposerCancelClient,
  type ComposerSendClient,
  type ComposerOutboxWriter,
  type QueueWriter,
  type QueuedComposerMessage,
} from "./actions";

const imageMetadata: AttachmentMetadata = {
  id: "img-1",
  mimeType: "image/png",
  storageType: "web-indexeddb",
  storageKey: "img-1",
  fileName: "img-1.png",
  byteSize: 42,
  createdAt: 1,
};

const issueItem: ForgeSearchItem = {
  kind: "issue",
  number: 101,
  title: "Fix composer attachments",
  url: "https://github.com/acme/paseo/issues/101",
  state: "open",
  body: "Issue body",
  labels: ["composer"],
  baseRefName: null,
  headRefName: null,
};

const prItem: ForgeSearchItem = {
  kind: "change_request",
  number: 202,
  title: "Refactor composer attachments",
  url: "https://github.com/acme/paseo/pull/202",
  state: "open",
  body: "PR body",
  labels: ["composer"],
  baseRefName: "main",
  headRefName: "composer-attachments",
};

function imageWithId(id: string): AttachmentMetadata {
  return { ...imageMetadata, id, storageKey: id, fileName: `${id}.png` };
}

function reviewWorkspaceAttachment(
  body: string,
): Extract<WorkspaceComposerAttachment, { kind: "review" }> {
  const attachment: Extract<AgentAttachment, { type: "review" }> = {
    type: "review",
    mimeType: "application/paseo-review",
    cwd: "/repo",
    mode: "uncommitted",
    baseRef: null,
    comments: [
      {
        filePath: "src/example.ts",
        side: "new",
        lineNumber: 41,
        body,
        context: {
          hunkHeader: "@@ -40,2 +40,2 @@",
          targetLine: {
            oldLineNumber: null,
            newLineNumber: 41,
            type: "add",
            content: "const value = newValue;",
          },
          lines: [
            {
              oldLineNumber: null,
              newLineNumber: 41,
              type: "add",
              content: "const value = newValue;",
            },
          ],
        },
      },
    ],
  };
  return {
    kind: "review",
    reviewDraftKey: `review:${body}`,
    commentCount: 1,
    attachment,
  };
}

function browserElementWorkspaceAttachment(): Extract<
  WorkspaceComposerAttachment,
  { kind: "browser_element" }
> {
  return {
    kind: "browser_element",
    attachment: {
      url: "https://example.com/page",
      selector: "button.primary",
      tag: "button",
      text: "Save",
      outerHTML: '<button class="primary">Save</button>',
      computedStyles: { display: "flex" },
      boundingRect: { x: 1, y: 2, width: 80, height: 32 },
      reactSource: null,
      parentChain: ["form.settings"],
      children: [],
      formatted: '<browser-element url="https://example.com/page">button.primary</browser-element>',
    },
  };
}

function createFakePersister(): AttachmentPersister & {
  blobCalls: Array<{ blob: Blob; mimeType: string; fileName: string | null }>;
  dataUrlCalls: Array<{ dataUrl: string; mimeType: string; fileName: string | null }>;
  fileUriCalls: Array<{ uri: string; mimeType: string; fileName: string | null }>;
  deletedBatches: AttachmentMetadata[][];
} {
  const blobCalls: Array<{ blob: Blob; mimeType: string; fileName: string | null }> = [];
  const dataUrlCalls: Array<{ dataUrl: string; mimeType: string; fileName: string | null }> = [];
  const fileUriCalls: Array<{ uri: string; mimeType: string; fileName: string | null }> = [];
  const deletedBatches: AttachmentMetadata[][] = [];
  return {
    blobCalls,
    dataUrlCalls,
    fileUriCalls,
    deletedBatches,
    persistFromBlob: async ({ blob, mimeType, fileName }) => {
      blobCalls.push({ blob, mimeType, fileName });
      return { ...imageMetadata, id: `blob-${blobCalls.length}` };
    },
    persistFromDataUrl: async ({ dataUrl, mimeType, fileName }) => {
      dataUrlCalls.push({ dataUrl, mimeType, fileName });
      return { ...imageMetadata, id: `data-url-${dataUrlCalls.length}` };
    },
    persistFromFileUri: async ({ uri, mimeType, fileName }) => {
      fileUriCalls.push({ uri, mimeType, fileName });
      return { ...imageMetadata, id: `uri-${fileUriCalls.length}` };
    },
    deleteAttachments: (metadata) => {
      deletedBatches.push(metadata);
    },
  };
}

interface FakeSendCall {
  agentId: string;
  text: string;
  options: {
    messageId: string;
    commandId: string;
    images: Array<{ data: string; mimeType: string }>;
    imageUploads?: Array<{ uploadId: string; mimeType: string }>;
    attachments: AgentAttachment[];
  };
}

function createFakeSendClient(
  options: {
    rejection?: Error;
    beforeRejection?: (call: FakeSendCall) => void;
    receiptStatus?: "in_flight" | "accepted" | "rejected";
  } = {},
): ComposerSendClient & { calls: FakeSendCall[] } {
  const calls: FakeSendCall[] = [];
  return {
    calls,
    sendAgentMessage: async (agentId, text, opts) => {
      const call = { agentId, text, options: opts };
      calls.push(call);
      if (options.rejection) {
        options.beforeRejection?.(call);
        throw options.rejection;
      }
      return { receiptStatus: options.receiptStatus ?? "accepted" };
    },
    uploadFile: async () => ({ requestId: "test", file: null, error: null }),
  };
}

interface FakeStream extends MessageSubmissionWriter {
  head: Map<string, StreamItem[]>;
  tail: Map<string, StreamItem[]>;
}

function createFakeStream(initialHead: Map<string, StreamItem[]> = new Map()): FakeStream {
  const fake: FakeStream = {
    head: new Map(initialHead),
    tail: new Map(),
    begin: (agentId, message) => {
      const current = readSubmission(fake, agentId);
      const stream = appendSubmittedUserMessage({
        tail: current.tail,
        head: current.head,
        message,
      });
      writeSubmission(fake, agentId, {
        ...stream,
        submissions: beginMessageSubmission(current.submissions, {
          clientMessageId: message.clientMessageId!,
        }),
      });
    },
    accept: (agentId, clientMessageId) => {
      const current = readSubmission(fake, agentId);
      writeSubmission(fake, agentId, {
        ...current,
        submissions: acceptMessageSubmission(current.submissions, clientMessageId),
      });
    },
    reject: (agentId, clientMessageId) => {
      const current = readSubmission(fake, agentId);
      const result = rejectMessageSubmission(current.submissions, clientMessageId);
      const stream =
        result.outcome === "rejected"
          ? removeSubmittedUserMessage({
              tail: current.tail,
              head: current.head,
              clientMessageId,
            })
          : current;
      writeSubmission(fake, agentId, { ...stream, submissions: result.submissions });
      return result.outcome;
    },
  };
  return fake;
}

const submissionsByFakeStream = new WeakMap<FakeStream, Map<string, MessageSubmissionRecord[]>>();

interface FakeSubmissionState {
  tail: StreamItem[];
  head: StreamItem[];
  submissions: MessageSubmissionRecord[];
}

function readSubmission(fake: FakeStream, agentId: string): FakeSubmissionState {
  return {
    tail: fake.tail.get(agentId) ?? [],
    head: fake.head.get(agentId) ?? [],
    submissions: submissionsByFakeStream.get(fake)?.get(agentId) ?? [],
  };
}

function writeSubmission(fake: FakeStream, agentId: string, state: FakeSubmissionState): void {
  fake.tail = new Map(fake.tail).set(agentId, state.tail);
  fake.head = new Map(fake.head).set(agentId, state.head);
  const submissions = submissionsByFakeStream.get(fake) ?? new Map();
  submissions.set(agentId, state.submissions);
  submissionsByFakeStream.set(fake, submissions);
}

function createFakeQueue(
  initial: Map<string, QueuedComposerMessage[]> = new Map(),
): QueueWriter & { state: Map<string, QueuedComposerMessage[]> } {
  const fake: QueueWriter & { state: Map<string, QueuedComposerMessage[]> } = {
    state: new Map(initial),
    read: (agentId) => fake.state.get(agentId) ?? [],
    write: (updater) => {
      fake.state = updater(fake.state);
    },
  };
  return fake;
}

function createFakeOutbox(): ComposerOutboxWriter & {
  records: Map<string, ComposerOutboxRecord>;
} {
  const records = new Map<string, ComposerOutboxRecord>();
  return {
    records,
    async enqueue(input) {
      const existing = records.get(input.id);
      if (existing) return existing;
      const record: ComposerOutboxRecord = {
        version: 1,
        ...input,
        status: input.intent === "queued" ? "queued" : "pending",
        createdAt: 1,
        updatedAt: 1,
        attemptCount: 0,
        lastError: null,
      };
      records.set(record.id, record);
      return record;
    },
    async mark(input) {
      const existing = records.get(input.id);
      if (!existing) return null;
      const record: ComposerOutboxRecord = {
        ...existing,
        ...(input.intent ? { intent: input.intent } : {}),
        status: input.status,
        updatedAt: existing.updatedAt + 1,
        attemptCount: existing.attemptCount + (input.incrementAttempt ? 1 : 0),
        lastError: input.lastError ?? null,
      };
      records.set(record.id, record);
      return record;
    },
    async remove(_serverId, id) {
      return records.delete(id);
    },
  };
}

const passthroughEncodeImages = async (images: AttachmentMetadata[]) =>
  images.map((image) => ({ data: image.id, mimeType: image.mimeType }));

describe("cancelComposerAgent", () => {
  function baseInput(): {
    client: ComposerCancelClient & { canceledIds: string[]; sources: Array<string | undefined> };
    agentId: string;
    isAgentRunning: boolean;
    isCancellingAgent: boolean;
    isConnected: boolean;
    source: "escape" | "button";
  } {
    const canceledIds: string[] = [];
    const sources: Array<string | undefined> = [];
    return {
      client: {
        canceledIds,
        sources,
        cancelAgent: async (id, options) => {
          canceledIds.push(id);
          sources.push(options?.source);
        },
      },
      agentId: "agent",
      isAgentRunning: true,
      isCancellingAgent: false,
      isConnected: true,
      source: "button",
    };
  }

  it("returns the cancel request when the agent is running, connected, and not already canceling", async () => {
    const input = baseInput();
    const result = cancelComposerAgent(input);
    expect(result).not.toBeNull();
    await result;
    expect(input.client.canceledIds).toEqual(["agent"]);
    expect(input.client.sources).toEqual(["button"]);
  });

  it("sends the interrupt source with the cancel request", async () => {
    const input = { ...baseInput(), source: "escape" as const };
    await cancelComposerAgent(input);
    expect(input.client.sources).toEqual(["escape"]);
  });

  it("returns a rejected cancel request to the composer", async () => {
    const cancellationError = new Error("Provider rejected the interrupt");
    const input = baseInput();
    input.client.cancelAgent = async () => {
      throw cancellationError;
    };

    await expect(cancelComposerAgent(input)).rejects.toBe(cancellationError);
  });

  it("does nothing when the agent is not running", () => {
    const input = baseInput();
    const result = cancelComposerAgent({ ...input, isAgentRunning: false });
    expect(result).toBeNull();
    expect(input.client.canceledIds).toEqual([]);
  });

  it("does nothing when the agent is already being canceled", () => {
    const input = baseInput();
    const result = cancelComposerAgent({ ...input, isCancellingAgent: true });
    expect(result).toBeNull();
    expect(input.client.canceledIds).toEqual([]);
  });

  it("does nothing when disconnected or the client is null", () => {
    const input = baseInput();
    expect(cancelComposerAgent({ ...input, isConnected: false })).toBeNull();
    expect(cancelComposerAgent({ ...input, client: null })).toBeNull();
    expect(input.client.canceledIds).toEqual([]);
  });
});

describe("pickAndPersistImages", () => {
  it("returns [] when the picker yields nothing", async () => {
    const persister = createFakePersister();
    const result = await pickAndPersistImages({
      pickImages: async () => null,
      persister,
    });
    expect(result).toEqual([]);
    expect(persister.blobCalls).toEqual([]);
    expect(persister.fileUriCalls).toEqual([]);
  });

  it("persists blob sources via persistFromBlob with the picked mime type and file name", async () => {
    const persister = createFakePersister();
    const blob = new Blob(["image"]);
    const result = await pickAndPersistImages({
      pickImages: async () => [
        { source: { kind: "blob", blob }, mimeType: "image/png", fileName: "img-1.png" },
      ],
      persister,
    });
    expect(persister.blobCalls).toEqual([{ blob, mimeType: "image/png", fileName: "img-1.png" }]);
    expect(result.map((m) => m.id)).toEqual(["blob-1"]);
  });

  it("persists file_uri sources via persistFromFileUri", async () => {
    const persister = createFakePersister();
    const result = await pickAndPersistImages({
      pickImages: async () => [
        {
          source: { kind: "file_uri", uri: "/tmp/x.jpg" },
          mimeType: "image/jpeg",
          fileName: null,
        },
      ],
      persister,
    });
    expect(persister.fileUriCalls).toEqual([
      { uri: "/tmp/x.jpg", mimeType: "image/jpeg", fileName: null },
    ]);
    expect(result).toHaveLength(1);
  });

  it("persists data_url sources via persistFromDataUrl", async () => {
    const persister = createFakePersister();
    const dataUrl = "data:image/png;base64,AAEC";
    const result = await pickAndPersistImages({
      pickImages: async () => [
        {
          source: { kind: "data_url", dataUrl },
          mimeType: "image/png",
          fileName: "clipboard.png",
        },
      ],
      persister,
    });
    expect(persister.dataUrlCalls).toEqual([
      { dataUrl, mimeType: "image/png", fileName: "clipboard.png" },
    ]);
    expect(result).toHaveLength(1);
  });

  it("keeps the picked order when a later photo is saved first", async () => {
    const persister = createFakePersister();
    const persistFromFileUri = persister.persistFromFileUri;
    persister.persistFromFileUri = async (input) => {
      if (input.uri === "/tmp/c.jpg") await new Promise((resolve) => setTimeout(resolve, 5));
      return { ...(await persistFromFileUri(input)), id: input.uri };
    };
    const uris = ["/tmp/c.jpg", "/tmp/a.jpg", "/tmp/b.jpg"];
    const result = await pickAndPersistImages({
      pickImages: async () =>
        uris.map((uri) => ({ source: { kind: "file_uri" as const, uri }, mimeType: "image/jpeg" })),
      persister,
    });
    expect(result.map((image) => image.id)).toEqual(uris);
  });

  it("rolls back persisted siblings when one selected image cannot be saved", async () => {
    const persister = createFakePersister();
    persister.persistFromFileUri = async () => {
      throw new Error("unreadable image");
    };
    const blob = new Blob(["image"]);

    await expect(
      pickAndPersistImages({
        pickImages: async () => [
          { source: { kind: "blob", blob }, mimeType: "image/png", fileName: "ok.png" },
          {
            source: { kind: "file_uri", uri: "/tmp/broken.png" },
            mimeType: "image/png",
            fileName: "broken.png",
          },
        ],
        persister,
      }),
    ).rejects.toThrow("Failed to persist selected image attachments");
    expect(persister.deletedBatches).toHaveLength(1);
    expect(persister.deletedBatches[0]?.map((item) => item.id)).toEqual(["blob-1"]);
  });
});

describe("dispatchComposerAgentMessage", () => {
  it("removes the submitted prompt when the host rejects it", async () => {
    const rejection = new Error("Host rejected prompt");
    const client = createFakeSendClient({ rejection });
    const stream = createFakeStream();

    await expect(
      dispatchComposerAgentMessage({
        serverId: "server",
        outbox: createFakeOutbox(),
        client,
        agentId: "agent",
        text: "rejected prompt",
        attachments: [],
        encodeImages: passthroughEncodeImages,
        submission: stream,
      }),
    ).rejects.toBe(rejection);

    expect(stream.head.get("agent")).toEqual([]);
    expect(stream.tail.get("agent") ?? []).toEqual([]);
  });

  it("rolls back an already-running force send when its RPC fails", async () => {
    const stream = createFakeStream();
    const transportError = new Error("Force send failed while the prior turn was running");
    const client = createFakeSendClient({ rejection: transportError });

    await expect(
      dispatchComposerAgentMessage({
        serverId: "server",
        outbox: createFakeOutbox(),
        client,
        agentId: "agent",
        text: "force send",
        attachments: [],
        encodeImages: passthroughEncodeImages,
        submission: stream,
      }),
    ).rejects.toBe(transportError);

    expect(stream.tail.get("agent") ?? []).toEqual([]);
  });

  it("keeps the outbox but removes the optimistic row when delivery becomes unknown", async () => {
    const deliveryUnknown = new Error("socket closed after write");
    deliveryUnknown.name = "AgentCommandDeliveryUnknownError";
    const client = createFakeSendClient({ rejection: deliveryUnknown });
    const stream = createFakeStream();
    const outbox = createFakeOutbox();

    await expect(
      dispatchComposerAgentMessage({
        serverId: "server",
        outbox,
        client,
        agentId: "agent",
        text: "uncertain prompt",
        attachments: [],
        encodeImages: passthroughEncodeImages,
        submission: stream,
        clientMessageId: "message-unknown",
      }),
    ).resolves.toBeUndefined();

    expect(outbox.records.get("message-unknown")).toMatchObject({
      status: "delivery_unknown",
      attemptCount: 1,
      lastError: "socket closed after write",
    });
    expect(stream.tail.get("agent") ?? []).toEqual([]);
    expect(readSubmission(stream, "agent").submissions).toEqual([]);
  });

  it("keeps a non-steering in-flight message visible while its durable receipt reconciles", async () => {
    const client = createFakeSendClient({ receiptStatus: "in_flight" });
    const stream = createFakeStream();
    const outbox = createFakeOutbox();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox,
      client,
      agentId: "agent",
      text: "still processing",
      attachments: [],
      encodeImages: passthroughEncodeImages,
      submission: stream,
      clientMessageId: "message-in-flight",
    });

    expect(outbox.records.get("message-in-flight")).toMatchObject({ status: "in_flight" });
    expect(stream.tail.get("agent")?.[0]).toMatchObject({
      kind: "user_message",
      text: "still processing",
      clientMessageId: "message-in-flight",
    });
    expect(readSubmission(stream, "agent").submissions).toEqual([
      {
        clientMessageId: "message-in-flight",
        providerAcknowledged: false,
        rpcSettled: true,
      },
    ]);
  });

  it("keeps an in-flight steering message optimistic while its durable receipt reconciles", async () => {
    const client = createFakeSendClient({ receiptStatus: "in_flight" });
    const stream = createFakeStream();
    const outbox = createFakeOutbox();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox,
      client,
      agentId: "agent",
      text: "apply after compaction",
      attachments: [],
      encodeImages: passthroughEncodeImages,
      submission: stream,
      steering: true,
      clientMessageId: "steer-in-flight",
    });

    expect(outbox.records.get("steer-in-flight")).toMatchObject({
      status: "in_flight",
      steering: true,
    });
    expect(stream.tail.get("agent")?.[0]).toMatchObject({
      kind: "user_message",
      text: "apply after compaction",
      steering: true,
    });
    expect(readSubmission(stream, "agent").submissions).toEqual([
      {
        clientMessageId: "steer-in-flight",
        providerAcknowledged: false,
        rpcSettled: true,
      },
    ]);
  });

  it("keeps delivery-unknown steering optimistic for automatic receipt recovery", async () => {
    const deliveryUnknown = new Error("relay changed after write");
    deliveryUnknown.name = "AgentCommandDeliveryUnknownError";
    const client = createFakeSendClient({ rejection: deliveryUnknown });
    const stream = createFakeStream();
    const outbox = createFakeOutbox();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox,
      client,
      agentId: "agent",
      text: "continue after compaction",
      attachments: [],
      encodeImages: passthroughEncodeImages,
      submission: stream,
      steering: true,
      clientMessageId: "steer-delivery-unknown",
    });

    expect(outbox.records.get("steer-delivery-unknown")).toMatchObject({
      status: "delivery_unknown",
      steering: true,
    });
    expect(stream.tail.get("agent")?.[0]).toMatchObject({
      kind: "user_message",
      text: "continue after compaction",
      steering: true,
    });
    expect(readSubmission(stream, "agent").submissions).toEqual([
      {
        clientMessageId: "steer-delivery-unknown",
        providerAcknowledged: false,
        rpcSettled: false,
      },
    ]);
  });

  it("does not clear the composer transaction when durable admission fails", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();
    const outbox = createFakeOutbox();
    outbox.enqueue = async () => {
      throw new Error("outbox persistence failed");
    };

    await expect(
      dispatchComposerAgentMessage({
        serverId: "server",
        outbox,
        client,
        agentId: "agent",
        text: "must persist",
        attachments: [],
        encodeImages: passthroughEncodeImages,
        submission: stream,
      }),
    ).rejects.toThrow("outbox persistence failed");
    expect(client.calls).toEqual([]);
    expect(stream.tail.get("agent") ?? []).toEqual([]);
  });

  it("marks an optimistic active-turn submission as steering", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "new mid-turn context",
      attachments: [],
      encodeImages: passthroughEncodeImages,
      submission: stream,
      steering: true,
    });

    expect(stream.tail.get("agent")?.[0]).toMatchObject({
      kind: "user_message",
      text: "new mid-turn context",
      steering: true,
    });
  });

  it("does not swallow a transport error when submission state is missing", async () => {
    const transportError = new Error("Connection lost with unknown submission state");
    const client = createFakeSendClient({ rejection: transportError });
    const submission: MessageSubmissionWriter = {
      begin: () => {},
      accept: () => {},
      reject: () => "unknown",
    };

    await expect(
      dispatchComposerAgentMessage({
        serverId: "server",
        outbox: createFakeOutbox(),
        client,
        agentId: "agent",
        text: "unknown state",
        attachments: [],
        encodeImages: passthroughEncodeImages,
        submission,
      }),
    ).rejects.toBe(transportError);
  });

  it("names a missing image file and tells the user to remove and re-attach it", async () => {
    const client = createFakeSendClient();
    const outbox = createFakeOutbox();
    const missing = { ...imageWithId("att_missing"), fileName: "element-div.png" };
    const present = imageWithId("att_present");
    const enoent = Object.assign(
      new Error("ENOENT: no such file or directory, open '/home/.paseo/att_missing.png'"),
      { code: "ENOENT" },
    );

    const failure = await dispatchComposerAgentMessage({
      serverId: "server",
      outbox,
      client,
      agentId: "agent",
      text: "look at this",
      attachments: [
        { kind: "image", metadata: present },
        { kind: "image", metadata: missing },
      ],
      encodeImages: async (images) => {
        if (images.some((image) => image.id === missing.id)) {
          throw new Error(
            "Failed to read image attachment 'element-div.png'. The message was not sent. " +
              enoent.message,
            { cause: enoent },
          );
        }
        return images.map((image) => ({ data: image.id, mimeType: image.mimeType }));
      },
      submission: createFakeStream(),
      clientMessageId: "missing-image",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      "The image 'element-div.png' is no longer on this device, so the message was not sent. Remove it and attach it again.",
    );
    expect(client.calls).toEqual([]);
    expect(outbox.records.has("missing-image")).toBe(false);
  });

  it("keeps other image read errors as they are", async () => {
    const client = createFakeSendClient();
    const decodeError = new Error("Failed to read image attachment 'a.png'. Unsupported image");

    await expect(
      dispatchComposerAgentMessage({
        serverId: "server",
        outbox: createFakeOutbox(),
        client,
        agentId: "agent",
        text: "x",
        attachments: [{ kind: "image", metadata: imageWithId("a") }],
        encodeImages: async () => {
          throw decodeError;
        },
        submission: createFakeStream(),
      }),
    ).rejects.toBe(decodeError);
  });

  it("refuses inline images that would overflow the relay frame on a host without imageUploads", async () => {
    const client = createFakeSendClient();
    const outbox = createFakeOutbox();
    const bigBase64 = "A".repeat(25 * 1024 * 1024);

    const failure = await dispatchComposerAgentMessage({
      serverId: "server",
      outbox,
      client,
      agentId: "agent",
      text: "two photos",
      attachments: [
        { kind: "image", metadata: imageWithId("p1") },
        { kind: "image", metadata: imageWithId("p2") },
      ],
      encodeImages: async (images) =>
        images.map(() => ({ data: bigBase64.slice(0, 13 * 1024 * 1024), mimeType: "image/jpeg" })),
      submission: createFakeStream(),
      clientMessageId: "too-big-inline",
    }).catch((error: unknown) => error);

    expect((failure as Error).message).toBe(
      "These images are too large to send to this host in one message. Update Daseo on the host, or send fewer or smaller images.",
    );
    expect(client.calls).toEqual([]);
    expect(outbox.records.has("too-big-inline")).toBe(false);
  });

  it("sends large images inline when they fit the relay frame on a host without imageUploads", async () => {
    const client = createFakeSendClient();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "one photo",
      attachments: [{ kind: "image", metadata: imageWithId("p1") }],
      encodeImages: async () => [{ data: "A".repeat(10 * 1024 * 1024), mimeType: "image/jpeg" }],
      submission: createFakeStream(),
    });

    expect(client.calls).toHaveLength(1);
  });

  it("sends images through the chunked upload when the host supports imageUploads", async () => {
    const client = createFakeSendClient();
    const uploads: Array<{ fileName: string; mimeType: string; bytes: Uint8Array }> = [];
    client.getLastServerInfoMessage = () => ({ features: { imageUploads: true } });
    client.uploadFile = async (file) => {
      uploads.push(file);
      return {
        requestId: "upload-request",
        file: {
          type: "uploaded_file",
          id: `upload_${uploads.length}`,
          fileName: file.fileName,
          mimeType: file.mimeType,
          size: file.bytes.byteLength,
          path: `/uploads/upload_${uploads.length}/${file.fileName}`,
        },
        error: null,
      };
    };

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "photo",
      attachments: [{ kind: "image", metadata: imageWithId("img-upload") }],
      encodeImages: async () => [{ data: "aGVsbG8=", mimeType: "image/jpeg" }],
      submission: createFakeStream(),
    });

    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.fileName).toBe("image-1.jpg");
    expect(new TextDecoder().decode(uploads[0]?.bytes)).toBe("hello");
    expect(client.calls[0]?.options.images).toEqual([]);
    expect(client.calls[0]?.options.imageUploads).toEqual([
      { uploadId: "upload_1", mimeType: "image/jpeg" },
    ]);
  });

  it("sends a synced draft's images by their attach-time upload id, uploading only the rest (delta 139)", async () => {
    const client = createFakeSendClient();
    const uploads: string[] = [];
    const encoded: string[] = [];
    client.getLastServerInfoMessage = () => ({ features: { imageUploads: true } });
    client.uploadFile = async (file) => {
      uploads.push(file.fileName);
      return {
        requestId: "upload-request",
        file: {
          type: "uploaded_file",
          id: `upload_now_${uploads.length}`,
          fileName: file.fileName,
          mimeType: file.mimeType,
          size: file.bytes.byteLength,
          path: `/uploads/upload_now_${uploads.length}/${file.fileName}`,
        },
        error: null,
      };
    };
    const fromOtherDevice = {
      ...imageWithId("img-remote"),
      storageType: "host-upload" as const,
      storageKey: "upload_phone",
      hostUpload: { uploadId: "upload_phone", mimeType: "image/jpeg", thumbnail: null },
    };
    const attachedHere = {
      ...imageWithId("img-here"),
      hostUpload: { uploadId: "upload_here", mimeType: "image/png", thumbnail: null },
    };

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "photos",
      attachments: [
        { kind: "image", metadata: fromOtherDevice },
        { kind: "image", metadata: imageWithId("img-new") },
        { kind: "image", metadata: attachedHere },
      ],
      encodeImages: async (images) => {
        encoded.push(...images.map((image) => image.id));
        return images.map(() => ({ data: "aGVsbG8=", mimeType: "image/jpeg" }));
      },
      submission: createFakeStream(),
    });

    expect(encoded).toEqual(["img-new"]);
    expect(uploads).toHaveLength(1);
    expect(client.calls[0]?.options.images).toEqual([]);
    expect(client.calls[0]?.options.imageUploads).toEqual([
      { uploadId: "upload_phone", mimeType: "image/jpeg" },
      { uploadId: "upload_now_1", mimeType: "image/jpeg" },
      { uploadId: "upload_here", mimeType: "image/png" },
    ]);
  });

  it("sends text + image data + structured attachments and appends user_message to the tail when head is empty", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();
    const image = imageWithId("img-2");

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "send attachments",
      attachments: [
        { kind: "image", metadata: image },
        { kind: "github_pr", item: prItem },
      ],
      encodeImages: passthroughEncodeImages,
      submission: stream,
    });

    expect(client.calls).toHaveLength(1);
    const [call] = client.calls;
    expect(call.agentId).toBe("agent");
    expect(call.text).toBe("send attachments");
    expect(call.options.images).toEqual([{ data: image.id, mimeType: image.mimeType }]);
    expect(call.options.attachments).toEqual([
      {
        type: "forge_change_request",
        mimeType: "application/paseo-forge-change-request",
        forge: "github",
        number: 202,
        title: "Refactor composer attachments",
        url: "https://github.com/acme/paseo/pull/202",
        body: "PR body",
        baseRefName: "main",
        headRefName: "composer-attachments",
      },
    ]);

    expect(stream.head.get("agent")).toEqual([]);
    const tail = stream.tail.get("agent");
    expect(tail).toHaveLength(1);
    const userMessage = tail?.[0] as Extract<StreamItem, { kind: "user_message" }>;
    expect(userMessage.kind).toBe("user_message");
    expect(userMessage.text).toBe("send attachments");
    expect(userMessage.images).toEqual([image]);
    expect(userMessage.attachments).toEqual(call.options.attachments);
    expect(userMessage.id).toBe(call.options.messageId);
    expect(userMessage.clientMessageId).toBe(call.options.messageId);
    expect(userMessage.messageId).toBeUndefined();
  });

  it("can send legacy GitHub attachment payloads for old daemons", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "send old attachment",
      attachments: [{ kind: "forge_change_request", item: prItem }],
      attachmentSubmitFormat: "legacy-github",
      encodeImages: passthroughEncodeImages,
      submission: stream,
    });

    expect(client.calls[0].options.attachments).toEqual([
      {
        type: "github_pr",
        mimeType: "application/github-pr",
        number: 202,
        title: "Refactor composer attachments",
        url: "https://github.com/acme/paseo/pull/202",
        body: "PR body",
        baseRefName: "main",
        headRefName: "composer-attachments",
      },
    ]);
  });

  it("appends to the existing head when one is present", async () => {
    const existingItem: StreamItem = {
      kind: "user_message",
      id: "prior",
      text: "prior",
      timestamp: new Date(0),
    };
    const stream = createFakeStream(new Map([["agent", [existingItem]]]));
    const client = createFakeSendClient();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "next message",
      attachments: [],
      encodeImages: passthroughEncodeImages,
      submission: stream,
    });

    expect(stream.head.get("agent")).toHaveLength(2);
    expect(stream.tail.get("agent")).toEqual([]);
  });

  it("submits empty wire arrays when no attachments are provided", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "plain message",
      attachments: [],
      encodeImages: passthroughEncodeImages,
      submission: stream,
    });

    expect(client.calls[0]?.options).toMatchObject({
      images: [],
      attachments: [],
    });
  });

  it("serializes workspace review attachments through the structured attachment path", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();
    const review = reviewWorkspaceAttachment("Please simplify this.");

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "review this",
      attachments: [review],
      encodeImages: passthroughEncodeImages,
      submission: stream,
    });

    expect(client.calls[0]?.options.attachments).toEqual([review.attachment]);
    expect(client.calls[0]?.options.images).toEqual([]);
  });

  it("serializes browser_element workspace attachments as text attachments at the wire boundary", async () => {
    const client = createFakeSendClient();
    const stream = createFakeStream();
    const browserElement = browserElementWorkspaceAttachment();

    await dispatchComposerAgentMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      client,
      agentId: "agent",
      text: "inspect element",
      attachments: [browserElement],
      encodeImages: passthroughEncodeImages,
      submission: stream,
    });

    expect(client.calls[0]?.options.attachments).toEqual([
      {
        type: "text",
        mimeType: "text/plain",
        title: "Browser element · button",
        text: browserElement.attachment.formatted,
      },
    ]);
  });
});

describe("queueComposerMessage", () => {
  it("queues a trimmed message under the agent id and returns the new entry", async () => {
    const queue = createFakeQueue();
    const result = await queueComposerMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      text: "  draft  ",
      attachments: [],
      queue,
    });

    expect(result.queued?.text).toBe("draft");
    expect(queue.state.get("agent")).toEqual([
      { id: result.queued?.id, text: "draft", attachments: [] },
    ]);
  });

  it("does not queue an empty message with no attachments", async () => {
    const queue = createFakeQueue();
    const result = await queueComposerMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      text: "   ",
      attachments: [],
      queue,
    });
    expect(result.queued).toBeNull();
    expect(queue.state.get("agent")).toBeUndefined();
  });

  it("captures workspace review attachments at queue time alongside user attachments", async () => {
    const queue = createFakeQueue();
    const review = reviewWorkspaceAttachment("Initial queued review.");
    const image = imageWithId("img-queue");
    await queueComposerMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      text: "queue this",
      attachments: [{ kind: "image", metadata: image }, review],
      queue,
    });

    expect(queue.state.get("agent")?.[0]?.attachments).toEqual([
      { kind: "image", metadata: image },
      review,
    ]);
  });
});

describe("editQueuedComposerMessage", () => {
  it("returns null and leaves the queue untouched when the message id is missing", async () => {
    const queue = createFakeQueue(
      new Map([["agent", [{ id: "other", text: "other", attachments: [] }]]]),
    );
    const result = await editQueuedComposerMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      messageId: "missing",
      queue,
    });
    expect(result).toBeNull();
    expect(queue.state.get("agent")).toHaveLength(1);
  });

  it("brings reordered images back from the queue in their order", async () => {
    const attachments = ["c", "a", "b"].map((id) => ({
      kind: "image" as const,
      metadata: {
        id,
        mimeType: "image/png",
        storageType: "web-indexeddb" as const,
        storageKey: id,
        createdAt: 0,
      },
    }));
    const queue = createFakeQueue();
    const outbox = createFakeOutbox();
    const target = { serverId: "server", agentId: "agent", queue, outbox };
    const { queued } = await queueComposerMessage({ ...target, text: "look", attachments });
    const restored = await editQueuedComposerMessage({ ...target, messageId: queued?.id ?? "" });
    expect(restored?.attachments).toEqual(attachments);
  });

  it("resolves an uncertain receipt as discarded before restoring the draft", async () => {
    const queue = createFakeQueue(
      new Map([
        [
          "agent",
          [
            {
              id: "ambiguous-1",
              text: "restore me",
              attachments: [],
              resolution: { status: "in_flight" },
            },
          ],
        ],
      ]),
    );
    const resolveAgentCommandReceipt = vi.fn().mockResolvedValue({
      status: "rejected",
      error: "Discarded by operator",
    });

    await expect(
      editQueuedComposerMessage({
        serverId: "server",
        outbox: createFakeOutbox(),
        agentId: "agent",
        messageId: "ambiguous-1",
        queue,
        receiptResolver: {
          getAgentCommandReceipt: vi.fn(),
          resolveAgentCommandReceipt,
        },
      }),
    ).resolves.toEqual({ text: "restore me", attachments: [] });
    expect(resolveAgentCommandReceipt).toHaveBeenCalledWith("ambiguous-1", "discard");
    expect(queue.state.get("agent")).toEqual([]);
  });

  it("returns the text and only user attachments, removing the queued entry", async () => {
    const review = reviewWorkspaceAttachment("Queued snapshot.");
    const image = imageWithId("img-queued-edit");
    const queue = createFakeQueue(
      new Map([
        [
          "agent",
          [
            {
              id: "msg-1",
              text: "queued draft",
              attachments: [{ kind: "image", metadata: image }, review],
            },
          ],
        ],
      ]),
    );

    const result = await editQueuedComposerMessage({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      messageId: "msg-1",
      queue,
    });
    expect(result).toEqual({
      text: "queued draft",
      attachments: [{ kind: "image", metadata: image }],
    });
    expect(queue.state.get("agent")).toEqual([]);
  });
});

describe("discardQueuedComposerMessage", () => {
  it("settles an uncertain receipt before removing the local record", async () => {
    const queue = createFakeQueue(
      new Map([
        [
          "agent",
          [
            {
              id: "discard-1",
              text: "discard me",
              attachments: [],
              resolution: { status: "delivery_unknown" },
            },
          ],
        ],
      ]),
    );
    const outbox = createFakeOutbox();
    await outbox.enqueue({
      id: "discard-1",
      serverId: "server",
      agentId: "agent",
      text: "discard me",
      attachments: [],
      intent: "dispatch",
    });
    const resolveAgentCommandReceipt = vi.fn().mockResolvedValue({
      status: "rejected",
      error: "Discarded by operator",
    });

    await expect(
      discardQueuedComposerMessage({
        serverId: "server",
        agentId: "agent",
        messageId: "discard-1",
        queue,
        outbox,
        receiptResolver: {
          getAgentCommandReceipt: vi.fn(),
          resolveAgentCommandReceipt,
        },
      }),
    ).resolves.toBe("discarded");
    expect(resolveAgentCommandReceipt).toHaveBeenCalledWith("discard-1", "discard");
    expect(outbox.records.has("discard-1")).toBe(false);
    expect(queue.state.get("agent")).toEqual([]);
  });
});

describe("sendQueuedComposerMessageNow", () => {
  it("returns missing without submitting when the message id is gone", async () => {
    const queue = createFakeQueue();
    const submitted: Array<{
      text: string;
      attachments: ComposerAttachment[];
      clientMessageId: string;
    }> = [];
    const result = await sendQueuedComposerMessageNow({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      messageId: "msg-1",
      queue,
      submitMessage: async (input) => {
        submitted.push(input);
      },
    });
    expect(result).toEqual({ status: "missing" });
    expect(submitted).toEqual([]);
  });

  it("removes the queued entry and submits its text + attachments", async () => {
    const review = reviewWorkspaceAttachment("Queued for send.");
    const queue = createFakeQueue(
      new Map([["agent", [{ id: "msg-1", text: "send me", attachments: [review] }]]]),
    );
    const submitted: Array<{
      text: string;
      attachments: ComposerAttachment[];
      clientMessageId: string;
    }> = [];
    const result = await sendQueuedComposerMessageNow({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      messageId: "msg-1",
      queue,
      submitMessage: async (input) => {
        submitted.push(input);
      },
    });
    expect(result).toEqual({ status: "submitted" });
    expect(queue.state.get("agent")).toEqual([]);
    expect(submitted).toEqual([
      { text: "send me", attachments: [review], clientMessageId: "msg-1" },
    ]);
  });

  it("requires an explicit retry resolution before resending uncertain delivery", async () => {
    const queue = createFakeQueue(
      new Map([
        [
          "agent",
          [
            {
              id: "ambiguous-1",
              text: "retry me",
              attachments: [],
              resolution: { status: "delivery_unknown" },
            },
          ],
        ],
      ]),
    );
    const resolveAgentCommandReceipt = vi.fn().mockResolvedValue({
      status: "retry_ready",
      error: null,
    });
    const submitted = vi.fn().mockResolvedValue(undefined);

    await expect(
      sendQueuedComposerMessageNow({
        serverId: "server",
        outbox: createFakeOutbox(),
        agentId: "agent",
        messageId: "ambiguous-1",
        queue,
        submitMessage: submitted,
        receiptResolver: {
          getAgentCommandReceipt: vi.fn(),
          resolveAgentCommandReceipt,
        },
      }),
    ).resolves.toEqual({ status: "submitted" });
    expect(resolveAgentCommandReceipt).toHaveBeenCalledWith("ambiguous-1", "retry");
    expect(submitted).toHaveBeenCalledWith({
      text: "retry me",
      attachments: [],
      clientMessageId: "ambiguous-1",
    });
  });

  it("removes an uncertain queue item without resending when the receipt is already accepted", async () => {
    const queue = createFakeQueue(
      new Map([
        [
          "agent",
          [
            {
              id: "accepted-1",
              text: "already sent",
              attachments: [],
              resolution: { status: "in_flight" },
            },
          ],
        ],
      ]),
    );
    const submitted = vi.fn();

    await expect(
      sendQueuedComposerMessageNow({
        serverId: "server",
        outbox: createFakeOutbox(),
        agentId: "agent",
        messageId: "accepted-1",
        queue,
        submitMessage: submitted,
        receiptResolver: {
          getAgentCommandReceipt: vi.fn(),
          resolveAgentCommandReceipt: vi.fn().mockResolvedValue({
            status: "accepted",
            error: null,
          }),
        },
      }),
    ).resolves.toEqual({ status: "already_accepted" });
    expect(submitted).not.toHaveBeenCalled();
    expect(queue.state.get("agent")).toEqual([]);
  });

  it("restores the queued entry to the front and surfaces the error message on failure", async () => {
    const queue = createFakeQueue(
      new Map([
        [
          "agent",
          [
            { id: "msg-1", text: "first", attachments: [] },
            { id: "msg-2", text: "second", attachments: [] },
          ],
        ],
      ]),
    );
    const result = await sendQueuedComposerMessageNow({
      serverId: "server",
      outbox: createFakeOutbox(),
      agentId: "agent",
      messageId: "msg-1",
      queue,
      submitMessage: async () => {
        throw new Error("network down");
      },
    });
    expect(result).toEqual({ status: "failed", errorMessage: "network down" });
    const state = queue.state.get("agent");
    expect(state?.map((m) => m.id)).toEqual(["msg-1", "msg-2"]);
  });
});

describe("removeComposerAttachmentAtIndex", () => {
  it("removes an image attachment and asks the persister to delete the underlying metadata", () => {
    const image = imageWithId("img-remove");
    const persister = createFakePersister();
    const next = removeComposerAttachmentAtIndex({
      attachments: [{ kind: "image", metadata: image }] satisfies UserComposerAttachment[],
      index: 0,
      deleteAttachments: persister.deleteAttachments,
    });
    expect(next).toEqual([]);
    expect(persister.deletedBatches).toEqual([[image]]);
  });

  it("removes a github attachment without scheduling any storage deletes", () => {
    const persister = createFakePersister();
    const next = removeComposerAttachmentAtIndex({
      attachments: [
        { kind: "github_issue", item: issueItem },
        { kind: "github_pr", item: prItem },
      ] satisfies UserComposerAttachment[],
      index: 0,
      deleteAttachments: persister.deleteAttachments,
    });
    expect(next).toEqual([{ kind: "github_pr", item: prItem }]);
    expect(persister.deletedBatches).toEqual([]);
  });
});

describe("openComposerAttachment", () => {
  it("opens the lightbox for image attachments", () => {
    const image = imageWithId("img-body");
    const lightboxCalls: AttachmentMetadata[] = [];
    const externalUrlCalls: string[] = [];
    openComposerAttachment({
      attachment: { kind: "image", metadata: image },
      setLightboxMetadata: (metadata) => {
        lightboxCalls.push(metadata);
      },
      openWorkspaceAttachment: () => false,
      openExternalUrl: (url) => {
        externalUrlCalls.push(url);
      },
    });
    expect(lightboxCalls).toEqual([image]);
    expect(externalUrlCalls).toEqual([]);
  });

  it("delegates workspace review attachments to the workspace opener", () => {
    const review = reviewWorkspaceAttachment("Open me.");
    const workspaceCalls: ComposerAttachment[] = [];
    openComposerAttachment({
      attachment: review,
      setLightboxMetadata: () => {
        throw new Error("unexpected lightbox call");
      },
      openWorkspaceAttachment: ({ attachment }) => {
        workspaceCalls.push(attachment);
        return true;
      },
      openExternalUrl: () => {
        throw new Error("unexpected external url call");
      },
    });
    expect(workspaceCalls).toEqual([review]);
  });

  it("opens GitHub item URLs through the external url opener", () => {
    const externalUrlCalls: string[] = [];
    openComposerAttachment({
      attachment: { kind: "github_issue", item: issueItem },
      setLightboxMetadata: () => {
        throw new Error("unexpected lightbox call");
      },
      openWorkspaceAttachment: () => false,
      openExternalUrl: (url) => {
        externalUrlCalls.push(url);
      },
    });
    expect(externalUrlCalls).toEqual([issueItem.url]);
  });

  it("opens plugin resource URLs through the external url opener", () => {
    const externalUrlCalls: string[] = [];
    openComposerAttachment({
      attachment: {
        kind: "plugin_resource",
        pluginId: "linear",
        sourceId: "issues",
        sourceTitle: "Linear issue",
        sourceIcon: "CircleDot",
        item: {
          id: "issue-uuid",
          identifier: "ENG-123",
          title: "Plugin attachments",
          url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
          text: "Linear issue ENG-123: Plugin attachments",
          resourceType: "issue",
        },
      },
      setLightboxMetadata: () => {
        throw new Error("unexpected lightbox call");
      },
      openWorkspaceAttachment: () => false,
      openExternalUrl: (url) => {
        externalUrlCalls.push(url);
      },
    });
    expect(externalUrlCalls).toEqual(["https://linear.app/acme/issue/ENG-123/plugin-attachments"]);
  });
});

describe("toggleGithubAttachment", () => {
  it("appends a GitHub issue when not already attached", () => {
    const next = toggleGithubAttachment([], issueItem);
    expect(next).toEqual([{ kind: "forge_issue", item: issueItem }]);
  });

  it("appends a GitHub PR when not already attached", () => {
    const next = toggleGithubAttachment([], prItem);
    expect(next).toEqual([{ kind: "forge_change_request", item: prItem }]);
  });

  it("removes an existing GitHub item with the same kind+number", () => {
    const next = toggleGithubAttachment([{ kind: "github_issue", item: issueItem }], issueItem);
    expect(next).toEqual([]);
  });

  it("does not affect other items with different kind or number", () => {
    const start: UserComposerAttachment[] = [
      { kind: "github_issue", item: issueItem },
      { kind: "github_pr", item: prItem },
    ];
    const otherIssue: ForgeSearchItem = { ...issueItem, number: 999 };
    const next = toggleGithubAttachment(start, otherIssue);
    expect(next).toEqual([
      { kind: "github_issue", item: issueItem },
      { kind: "github_pr", item: prItem },
      { kind: "forge_issue", item: otherIssue },
    ]);
  });
});

describe("toggleGithubAttachmentFromPicker", () => {
  it("marks an existing GitHub item as removed when picker toggle removes it", () => {
    const markGithubAttachmentRemoved = vi.fn();
    const attachment: UserComposerAttachment = { kind: "github_pr", item: prItem };

    const next = toggleGithubAttachmentFromPicker({
      current: [attachment],
      item: prItem,
      markGithubAttachmentRemoved,
    });

    expect(next).toEqual([]);
    expect(markGithubAttachmentRemoved).toHaveBeenCalledTimes(1);
    expect(markGithubAttachmentRemoved).toHaveBeenCalledWith(attachment);
  });

  it("does not mark a GitHub item removed when picker toggle adds it", () => {
    const markGithubAttachmentRemoved = vi.fn();

    const next = toggleGithubAttachmentFromPicker({
      current: [],
      item: issueItem,
      markGithubAttachmentRemoved,
    });

    expect(next).toEqual([{ kind: "forge_issue", item: issueItem }]);
    expect(markGithubAttachmentRemoved).not.toHaveBeenCalled();
  });
});

describe("findGithubItemByOption / isAttachmentSelectedForGithubItem", () => {
  it("locates items via their composite kind:number id", () => {
    expect(findGithubItemByOption([issueItem, prItem], "issue:101")).toBe(issueItem);
    expect(findGithubItemByOption([issueItem, prItem], "change_request:202")).toBe(prItem);
    expect(findGithubItemByOption([issueItem], "change_request:404")).toBeUndefined();
  });

  it("recognizes when an attachment list already contains a matching GitHub item", () => {
    const attachments: ComposerAttachment[] = [
      { kind: "image", metadata: imageWithId("img-x") },
      { kind: "github_issue", item: issueItem },
      reviewWorkspaceAttachment("ignored"),
    ];
    expect(isAttachmentSelectedForGithubItem(attachments, issueItem)).toBe(true);
    expect(isAttachmentSelectedForGithubItem(attachments, prItem)).toBe(false);
  });
});
