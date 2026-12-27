// Upload data that is exchanged with the server as JSON in the '<field>-uploads'
// input. Keep these in sync with the TypedDicts in django_file_form/uploaded_file.py.
export interface InitialExistingFile {
  display_name?: string;
  name: string;
  size: number;
  type: "existing";
}
export type InitialFile =
  | InitialExistingFile
  | InitialPlaceholderFile
  | InitialS3File
  | InitialTusFile;

export interface InitialPlaceholderFile {
  id: number | string;
  name: string;
  signature: string;
  size: number;
  type: "placeholder";
}

export interface InitialS3File {
  id: string;
  name: string;
  original_name: string;
  signature: string;
  size: number;
  type: "s3";
}

export interface InitialTusFile {
  id: string;
  name: string;
  size: number;
  type: "tus";
  url: string;
}

export type UploadType =
  | "existing"
  | "placeholder"
  | "s3"
  | "tus"
  | "uploadedS3"
  | "uploadedTus";

interface UploadParameters {
  displayName?: string;
  name: string;
  status: UploadStatus;
  type: UploadType;
  uploadIndex: number;
}

type UploadStatus = "done" | "error" | "uploading";

// Wait times in ms before retrying a failed request; there is one retry for each value
export const DEFAULT_RETRY_DELAYS = [0, 1000, 3000, 5000];

abstract class BaseUpload {
  /**
   * The name that is shown to the user; the name identifies the file.
   * @internal
   */
  displayName: string;
  name: string;
  status: UploadStatus;
  type: UploadType;
  uploadIndex: number;

  constructor({
    displayName,
    name,
    status,
    type,
    uploadIndex
  }: UploadParameters) {
    this.displayName = displayName ?? name;
    this.name = name;
    this.status = status;
    this.type = type;
    this.uploadIndex = uploadIndex;
  }

  public async abort(): Promise<void> {
    //
  }
  public async delete(): Promise<void> {
    //
  }

  public abstract getId(): string | undefined;
  /**
   * Not part of the public API, so its name may be mangled.
   * @internal
   */
  public abstract getInitialFile(): InitialFile;
  public abstract getSize(): number | undefined;
}

export default BaseUpload;
