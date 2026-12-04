/** A Slack message that tagged the owner. */
export interface Incoming {
  channel: string;
  channelType: string;
  user: string;
  text: string;
  ts: string;
  threadTs?: string;
  /** Set when an uploader asks for files to go to S3. */
  upload?: boolean;
  /** You wrote to the agent yourself, in your DM with it. */
  direct?: boolean;
  /** You typed a command inside a conversation, so that conversation is what it is about. */
  refer?: boolean;
  /** False for an upload request that would not otherwise start a check. */
  tagged?: boolean;
  files?: SlackFile[];
}

export interface SlackFile {
  id: string;
  name: string;
  url: string;
  size: number;
}

export type CardStatus = "open" | "sent" | "discarded";

/** The result DM'd to the owner, kept so its buttons work after a restart. */
export interface Card {
  incoming: Incoming;
  who: string;
  where: string;
  permalink?: string;
  context: string;
  project: string | null;
  env: string | null;
  findings: string;
  reply: string;
  proposedChange: string | null;
  changeStarted: boolean;
}

export type UploadStatus = "open" | "uploading" | "done" | "discarded";

export interface UploadItem {
  path: string;
  original: string;
  /** File name without extension; the extension comes from the file's real content. */
  name: string;
  ext: string;
  contentType: string;
  size: number;
  /** An object already sits at this key, so uploading replaces it. */
  exists: boolean;
}

export interface UploadJob {
  incoming: Incoming;
  who: string;
  where: string;
  permalink?: string;
  dir: string;
  prefix: string;
  items: UploadItem[];
  note: string;
}

/** Someone's request that you haven't dealt with yet. */
export interface Pending {
  incoming: Incoming;
  who: string;
  where: string;
  permalink?: string;
}
