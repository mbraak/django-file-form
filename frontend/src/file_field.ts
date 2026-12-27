import type BaseUpload from "./uploads/base_upload.ts";
import type { InitialFile, UploadType } from "./uploads/base_upload.ts";

import AcceptedFileTypes from "./accepted_file_types.ts";
import DropArea from "./drop_area.ts";
import RenderUploadFile from "./render_upload_file.ts";
import S3Upload from "./uploads/s3_upload.ts";
import { RequestError } from "./uploads/s3_utils.ts";
import TusUpload from "./uploads/tus_upload.ts";
import { getExceededMaxSize } from "./uploads/tus_utils.ts";
import { createUploadedFile } from "./uploads/uploaded_file.ts";
import {
  findInput,
  getMetadataFieldName,
  getUploadsFieldName
} from "./util.ts";

export interface Callbacks {
  onClick?: ({ fieldName, fileName, type }: ClickEvent) => void;
  onDelete?: (upload: BaseUpload) => void;
  onError?: (error: unknown, upload: BaseUpload) => void;
  onProgress?: (
    bytesUploaded: number,
    bytesTotal: number,
    upload: BaseUpload
  ) => void;
  onSuccess?: (upload: BaseUpload) => void;
}

export type Translations = Record<string, string>;

export type UploadEvent = CustomEvent<UploadEventDetail>;

export interface UploadEventDetail {
  element: HTMLElement;
  fieldName: string;
  fileName: string;
  metaDataField: HTMLElement | null;
  upload: BaseUpload;
}

export type UploadEventName = "addUpload" | "removeUpload" | "uploadComplete";

interface ClickEvent {
  fieldName: string;
  fileName: string;
  id?: string;
  type: UploadType;
}

interface ConstructorParams {
  callbacks: Callbacks;
  chunkSize: number;
  csrfToken: string;
  fieldName: string;
  form: Element;
  formId: string;
  initial: InitialFile[];
  input: HTMLInputElement;
  multiple: boolean;
  parent: Element;
  prefix: null | string;
  retryDelays: null | number[];
  s3UploadDir: null | string;
  skipRequired: boolean;
  supportDropArea: boolean;
  translations: Translations;
  uploadUrl: string;
}

class FileField {
  acceptedFileTypes: AcceptedFileTypes;
  callbacks: Callbacks;
  chunkSize: number;
  csrfToken: string;
  fieldName: string;
  form: Element;
  formId: string;
  multiple: boolean;
  nextUploadIndex: number;
  prefix: null | string;
  renderer: RenderUploadFile;
  retryDelays: null | number[];
  s3UploadDir: null | string;
  supportDropArea: boolean;
  uploads: BaseUpload[];
  uploadUrl: string;

  // Uploads that are being removed. The result is false if it failed.
  private removals: Map<BaseUpload, Promise<boolean>>;

  constructor({
    callbacks,
    chunkSize,
    csrfToken,
    fieldName,
    form,
    formId,
    initial,
    input,
    multiple,
    parent,
    prefix,
    retryDelays,
    s3UploadDir,
    skipRequired,
    supportDropArea,
    translations,
    uploadUrl
  }: ConstructorParams) {
    this.callbacks = callbacks;
    this.chunkSize = chunkSize;
    this.csrfToken = csrfToken;
    this.fieldName = fieldName;
    this.form = form;
    this.formId = formId;
    this.multiple = multiple;
    this.prefix = prefix;
    this.retryDelays = retryDelays;
    this.s3UploadDir = s3UploadDir;
    this.supportDropArea = supportDropArea && !input.disabled;
    this.uploadUrl = uploadUrl;
    this.acceptedFileTypes = new AcceptedFileTypes(input.accept);

    this.removals = new Map();
    this.uploads = [];
    this.nextUploadIndex = 0;

    this.renderer = new RenderUploadFile({
      clickableFilenames: callbacks.onClick != null,
      input,
      parent,
      skipRequired,
      translations
    });
    const filesContainer = this.renderer.container;

    // No drop area for a disabled input
    if (this.supportDropArea) {
      this.initDropArea(filesContainer, input.accept);
    }

    this.addInitialFiles(initial);

    this.checkDropHint();

    input.addEventListener("change", this.onChange);
    filesContainer.addEventListener("click", this.handleClick);
  }

  async abortUpload(upload: BaseUpload): Promise<void> {
    this.renderer.disableCancel(upload.uploadIndex);

    try {
      await upload.abort();
    } catch {
      // The upload is stopped, but the server couldn't remove it. For example, because
      // the upload was just completed. The user doesn't want the file, so continue.
    }
  }

  addInitialFiles(initialFiles: InitialFile[]): void {
    if (initialFiles.length === 0) {
      return;
    }

    const { multiple, renderer } = this;

    const addInitialFile = (initialFile: InitialFile): void => {
      const upload = createUploadedFile({
        csrfToken: this.csrfToken,
        initialFile,
        uploadIndex: this.nextUploadIndex,
        uploadUrl: this.uploadUrl
      });
      this.uploads.push(upload);

      const element = renderer.addUploadedFile(
        upload.displayName,
        upload.uploadIndex,
        initialFile.size
      );

      this.emitEvent("addUpload", element, upload);
    };

    if (multiple) {
      for (const file of initialFiles) {
        addInitialFile(file);
        this.nextUploadIndex += 1;
      }
    } else {
      const initialFile = initialFiles[0];

      if (initialFile) {
        addInitialFile(initialFile);
      }
    }
  }

  checkDropHint(): void {
    if (!this.supportDropArea) {
      return;
    }

    const nonEmptyUploads = this.uploads.filter(e => Boolean(e));

    if (nonEmptyUploads.length === 0) {
      this.renderer.renderDropHint();
    } else {
      this.renderer.removeDropHint();
    }
  }

  emitEvent(
    eventName: UploadEventName,
    element: HTMLElement,
    upload: BaseUpload
  ): void {
    const detail: UploadEventDetail = {
      element,
      fieldName: this.fieldName,
      fileName: upload.name,
      metaDataField: this.getMetaDataField(),
      upload
    };

    this.form.dispatchEvent(
      new CustomEvent<UploadEventDetail>(eventName, { bubbles: true, detail })
    );
  }

  findUploadByName(fileName: string): BaseUpload | undefined {
    return this.uploads.find(upload => upload.name === fileName);
  }

  getMetaDataField(): HTMLElement | null {
    return findInput(
      this.form,
      getMetadataFieldName(this.fieldName, this.prefix),
      this.prefix
    );
  }

  getUploadByIndex(uploadIndex: number): BaseUpload | undefined {
    return this.uploads.find(upload => upload.uploadIndex === uploadIndex);
  }

  async handleCancel(upload: BaseUpload, moveFocus = false): Promise<void> {
    await this.removeOnce(upload, async () => {
      await this.abortUpload(upload);
      this.removeUploadFromList(upload, moveFocus);
      this.updatePlaceholderInput();
      this.renderer.announce("{filename} removed", upload.displayName);

      return true;
    });
  }

  handleClick = (e: Event): void => {
    const target = e.target as HTMLElement;

    const getUpload = (): BaseUpload | undefined => {
      const dataIndex = target.dataset.index;

      if (!dataIndex) {
        return undefined;
      }

      const uploadIndex = parseInt(dataIndex, 10);
      return this.getUploadByIndex(uploadIndex);
    };

    if (target.classList.contains("dff-delete")) {
      const upload = getUpload();

      if (upload) {
        void this.removeExistingUpload(upload, true);
      }
    } else if (target.classList.contains("dff-cancel")) {
      const upload = getUpload();

      if (upload) {
        void this.handleCancel(upload, true);
      }
    } else if (target.classList.contains("dff-filename")) {
      e.preventDefault();

      const upload = getUpload();

      if (upload?.status === "done" && this.callbacks.onClick) {
        this.callbacks.onClick({
          fieldName: this.fieldName,
          fileName: upload.name,
          id: upload.getId(),
          type: upload.type
        });
      }
    }
  };

  handleError = (upload: BaseUpload, error: unknown): void => {
    const maxSize =
      error instanceof RequestError
        ? error.maxSize
        : getExceededMaxSize(error, upload.getSize());

    this.renderer.setError(upload.uploadIndex, maxSize);

    if (maxSize == null) {
      this.renderer.announce("Upload failed: {filename}", upload.displayName);
    } else {
      this.renderer.announceTooLarge(upload.displayName, maxSize);
    }

    upload.status = "error";
    this.updatePlaceholderInput();

    const { onError } = this.callbacks;

    if (onError) {
      onError(error, upload);
    }
  };

  handleInvalidFiles = (files: File[]): void => {
    this.renderer.setErrorInvalidFiles(files);
  };

  handleProgress = (
    upload: BaseUpload,
    bytesUploaded: number,
    bytesTotal: number
  ): void => {
    const percentage =
      bytesTotal === 0 ? "0" : ((bytesUploaded / bytesTotal) * 100).toFixed(2);

    this.renderer.updateProgress(upload.uploadIndex, percentage);

    const { onProgress } = this.callbacks;

    if (onProgress) {
      onProgress(bytesUploaded, bytesTotal, upload);
    }
  };

  handleSuccess = (upload: BaseUpload): void => {
    const { renderer } = this;

    this.updatePlaceholderInput();

    renderer.clearInput();
    renderer.setSuccess(upload.uploadIndex, upload.getSize());
    renderer.announce("{filename} uploaded", upload.displayName);
    upload.status = "done";

    const { onSuccess } = this.callbacks;

    const element = this.renderer.findFileDiv(upload.uploadIndex);

    if (element) {
      this.emitEvent("uploadComplete", element, upload);
    }

    if (onSuccess) {
      onSuccess(upload);
    }
  };

  initDropArea(container: Element, inputAccept: string): void {
    new DropArea({
      container,
      inputAccept,
      onUploadFiles: this.uploadFiles,
      renderer: this.renderer
    });
  }

  onChange = (e: Event): void => {
    const files = (e.target as HTMLInputElement).files ?? ([] as File[]);
    const acceptedFiles: File[] = [];
    const invalidFiles: File[] = [];

    for (const file of files) {
      if (this.acceptedFileTypes.isAccepted(file)) {
        acceptedFiles.push(file);
      } else {
        invalidFiles.push(file);
      }
    }

    this.handleInvalidFiles([...invalidFiles]);
    void this.uploadFiles([...acceptedFiles]);

    this.renderer.clearInput();
  };

  // Returns false if the file couldn't be deleted from the server; then it's still in
  // the list.
  // moveFocus: whether the user removed the file, with the delete or cancel
  // button, and the focus should not be lost
  removeExistingUpload(
    upload: BaseUpload,
    moveFocus = false
  ): Promise<boolean> {
    return this.removeOnce(upload, async () => {
      const element = this.renderer.findFileDiv(upload.uploadIndex);

      if (element) {
        this.emitEvent("removeUpload", element, upload);
      }

      if (upload.status === "uploading") {
        await this.abortUpload(upload);
      } else if (upload.status === "done") {
        this.renderer.disableDelete(upload.uploadIndex);

        try {
          await upload.delete();
        } catch {
          this.renderer.setDeleteFailed(upload.uploadIndex, moveFocus);
          this.renderer.announce(
            "Delete failed: {filename}",
            upload.displayName
          );
          return false;
        }
      }

      this.removeUploadFromList(upload, moveFocus);
      this.updatePlaceholderInput();
      this.renderer.announce("{filename} removed", upload.displayName);

      return true;
    });
  }

  removeUploadFromList(upload: BaseUpload, moveFocus = false): void {
    this.renderer.deleteFile(upload.uploadIndex, moveFocus);

    const index = this.uploads.indexOf(upload);

    if (index >= 0) {
      this.uploads.splice(index, 1);
    }

    this.checkDropHint();

    const { onDelete } = this.callbacks;

    if (onDelete) {
      onDelete(upload);
    }
  }

  updatePlaceholderInput(): void {
    const input = findInput(
      this.form,
      getUploadsFieldName(this.fieldName, this.prefix),
      this.prefix
    );
    if (!input) {
      return;
    }

    // Leave out failed uploads. Otherwise they are rendered as uploaded files when
    // the form has validation errors.
    const placeholdersInfo: InitialFile[] = this.uploads
      .filter(upload => upload.status !== "error")
      .map(upload => upload.getInitialFile());

    input.value = JSON.stringify(placeholdersInfo);
  }

  async uploadFile(file: File): Promise<void> {
    const createUpload = (): S3Upload | TusUpload => {
      const { csrfToken, s3UploadDir } = this;

      if (s3UploadDir != null) {
        return new S3Upload({
          csrfToken,
          endpoint: uploadUrl,
          file,
          retryDelays: this.retryDelays,
          s3UploadDir,
          uploadIndex: newUploadIndex
        });
      } else {
        return new TusUpload({
          chunkSize: this.chunkSize,
          csrfToken: this.csrfToken,
          fieldName,
          file,
          formId,
          retryDelays: this.retryDelays,
          uploadIndex: newUploadIndex,
          uploadUrl
        });
      }
    };

    const { fieldName, formId, renderer, uploadUrl } = this;
    const fileName = file.name;
    let existingUpload = this.findUploadByName(fileName);
    const newUploadIndex = existingUpload
      ? existingUpload.uploadIndex
      : this.nextUploadIndex;

    if (!existingUpload) {
      this.nextUploadIndex += 1;
    }

    // Check again after removing an upload, because the same file can be selected
    // again in the meantime
    while (existingUpload) {
      if (!(await this.removeExistingUpload(existingUpload))) {
        return;
      }

      existingUpload = this.findUploadByName(fileName);
    }

    const upload = createUpload();

    upload.onError = (error: unknown) => {
      this.handleError(upload, error);
    };
    upload.onProgress = (bytesUploaded, bytesTotal) => {
      this.handleProgress(upload, bytesUploaded, bytesTotal);
    };
    upload.onSuccess = () => {
      // Ignore an upload that is completed after the user has removed it
      if (this.uploads.includes(upload)) {
        this.handleSuccess(upload);
      }
    };
    upload.start();

    this.uploads.push(upload);

    const element = renderer.addNewUpload(fileName, newUploadIndex);
    this.emitEvent("addUpload", element, upload);
  }

  uploadFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) {
      return;
    }

    if (!this.multiple) {
      // Remove the current file like the delete button does: abort an upload that
      // is still running, and delete an uploaded file from the server.
      // Another file can be selected in the meantime, so continue until there are no
      // uploads left.
      for (
        let upload = this.uploads[0];
        upload !== undefined;
        upload = this.uploads[0]
      ) {
        // Keep the current file if it can't be deleted
        if (!(await this.removeExistingUpload(upload))) {
          return;
        }
      }

      const file = files[0];

      if (file) {
        await this.uploadFile(file);
      }
    } else {
      for (const file of files) {
        await this.uploadFile(file);
      }
    }

    this.checkDropHint();
  };

  // Remove an upload, or wait for the result if it's already being removed
  private removeOnce(
    upload: BaseUpload,
    remove: () => Promise<boolean>
  ): Promise<boolean> {
    const currentRemoval = this.removals.get(upload);

    if (currentRemoval) {
      return currentRemoval;
    }

    const removal = remove().finally(() => {
      this.removals.delete(upload);
    });
    this.removals.set(upload, removal);

    return removal;
  }
}

export default FileField;
