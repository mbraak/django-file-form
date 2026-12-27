import BaseUpload, {
  type InitialExistingFile,
  type InitialFile,
  type InitialPlaceholderFile,
  type InitialS3File,
  type InitialTusFile,
  type UploadType
} from "./base_upload.ts";
import { deleteUpload } from "./tus_utils.ts";

interface BaseUploadedFileParameters {
  displayName?: string;
  name: string;
  size: number;
  type: UploadType;
  uploadIndex: number;
}

interface UploadedFileParameters {
  csrfToken: string;
  initialFile: InitialFile;
  uploadIndex: number;
  uploadUrl: string;
}

interface UploadedTusFileParameters {
  csrfToken: string;
  initialFile: InitialTusFile;
  uploadIndex: number;
  uploadUrl: string;
}

export abstract class BaseUploadedFile extends BaseUpload {
  size: number;

  constructor({
    displayName,
    name,
    size,
    type,
    uploadIndex
  }: BaseUploadedFileParameters) {
    super({ displayName, name, status: "done", type, uploadIndex });

    this.size = size;
  }

  public abort(): Promise<void> {
    return Promise.resolve();
  }

  public delete(): Promise<void> {
    return Promise.resolve();
  }

  public getSize(): number | undefined {
    return this.size;
  }
}

class PlaceholderFile extends BaseUploadedFile {
  id: number | string;
  signature: string;

  constructor(initialFile: InitialPlaceholderFile, uploadIndex: number) {
    super({
      name: initialFile.name,
      size: initialFile.size,
      type: "placeholder",
      uploadIndex
    });

    this.id = initialFile.id;
    this.signature = initialFile.signature;
  }

  public getId(): string | undefined {
    return undefined;
  }

  public getInitialFile(): InitialPlaceholderFile {
    return {
      id: this.id,
      name: this.name,
      signature: this.signature,
      size: this.size,
      type: "placeholder"
    };
  }
}

export class ExistingFile extends BaseUploadedFile {
  constructor(initialFile: InitialExistingFile, uploadIndex: number) {
    super({
      displayName: initialFile.display_name,
      name: initialFile.name,
      size: initialFile.size,
      type: "existing",
      uploadIndex
    });
  }

  public getId(): string | undefined {
    return undefined;
  }

  public getInitialFile(): InitialExistingFile {
    return {
      display_name: this.displayName,
      name: this.name,
      size: this.size,
      type: "existing"
    };
  }
}

export class UploadedS3File extends BaseUploadedFile {
  id: string;
  key: string;
  signature: string;

  constructor(initialFile: InitialS3File, uploadIndex: number) {
    super({
      name: initialFile.original_name || initialFile.name,
      size: initialFile.size,
      type: "uploadedS3",
      uploadIndex
    });

    this.id = initialFile.id;
    this.key = initialFile.name;
    this.signature = initialFile.signature;
  }

  public getId(): string | undefined {
    return this.id;
  }

  getInitialFile(): InitialS3File {
    return {
      id: this.id,
      name: this.key,
      original_name: this.name,
      signature: this.signature,
      size: this.size,
      type: "s3"
    };
  }
}

export class UploadedTusFile extends BaseUploadedFile {
  csrfToken: string;
  id: string;
  url: string;

  constructor({
    csrfToken,
    initialFile,
    uploadIndex,
    uploadUrl
  }: UploadedTusFileParameters) {
    super({
      name: initialFile.name,
      size: initialFile.size,
      type: "uploadedTus",
      uploadIndex
    });

    this.csrfToken = csrfToken;
    this.id = initialFile.id;
    this.url = `${uploadUrl}${initialFile.id}`;
  }

  public async delete(): Promise<void> {
    await deleteUpload(this.url, this.csrfToken);
  }

  public getId(): string | undefined {
    return this.id;
  }

  getInitialFile(): InitialTusFile {
    return {
      id: this.id,
      name: this.name,
      size: this.size,
      type: "tus",
      url: ""
    };
  }
}

export const createUploadedFile = ({
  csrfToken,
  initialFile,
  uploadIndex,
  uploadUrl
}: UploadedFileParameters): BaseUploadedFile => {
  switch (initialFile.type) {
    case "existing":
      return new ExistingFile(initialFile, uploadIndex);

    case "placeholder":
      return new PlaceholderFile(initialFile, uploadIndex);

    case "s3":
      return new UploadedS3File(initialFile, uploadIndex);

    case "tus":
      return new UploadedTusFile({
        csrfToken,
        initialFile,
        uploadIndex,
        uploadUrl
      });
  }
};
