import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { AttachmentDropzone } from "./attachment-dropzone";

function makeFile(name: string, type: string): File {
  return new File([new Uint8Array(4)], name, { type });
}

function dataTransferOf(files: File[]): DataTransfer {
  const items: { kind: string; type: string; getAsFile: () => File }[] = files.map((f) => ({
    kind: "file",
    type: f.type,
    getAsFile: () => f
  }));
  return {
    files: files as unknown as FileList,
    items: items as unknown as DataTransferItemList,
    types: ["Files"]
  } as unknown as DataTransfer;
}

describe("AttachmentDropzone", () => {
  test("calls onAdd with dropped files", () => {
    const onAdd = vi.fn();
    render(
      <AttachmentDropzone onAdd={onAdd}>
        <span>child</span>
      </AttachmentDropzone>
    );
    const zone = screen.getByText("child").parentElement!;
    const file = makeFile("a.png", "image/png");
    fireEvent.dragOver(zone, { dataTransfer: dataTransferOf([file]) });
    fireEvent.drop(zone, { dataTransfer: dataTransferOf([file]) });
    expect(onAdd).toHaveBeenCalledWith([file]);
  });

  test("disables file drops without disabling independent child actions", () => {
    const onAdd = vi.fn();
    const retry = vi.fn();
    render(<AttachmentDropzone onAdd={onAdd} disabled><button onClick={retry}>Retry request</button></AttachmentDropzone>);
    const button = screen.getByRole('button', {name:'Retry request'});
    fireEvent.drop(button.parentElement!, {dataTransfer:dataTransferOf([makeFile('a.png','image/png')])});
    expect(onAdd).not.toHaveBeenCalled();
    expect(button.closest('[aria-disabled="true"]')).toBeNull();
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledOnce();
  });

  test("tracks nested dragenter/dragleave without flickering and shows overlay until exit", () => {
    const onAdd = vi.fn();
    render(
      <AttachmentDropzone onAdd={onAdd} overlayLabel="Drop files here">
        <div data-testid="inner-child">child</div>
      </AttachmentDropzone>,
    );
    const child = screen.getByTestId("inner-child");
    const zone = child.parentElement!;
    const dt = dataTransferOf([makeFile("report.pdf", "application/pdf")]);

    fireEvent.dragEnter(zone, { dataTransfer: dt });
    expect(screen.getByTestId("chat-dropzone-overlay")).toHaveTextContent("Drop files here");
    // Entering a nested child increments counter; leaving outer keeps overlay visible.
    fireEvent.dragEnter(child, { dataTransfer: dt });
    fireEvent.dragLeave(zone, { dataTransfer: dt });
    expect(screen.getByTestId("chat-dropzone-overlay")).toBeInTheDocument();
    // Leaving the last nested target hides overlay.
    fireEvent.dragLeave(child, { dataTransfer: dt });
    expect(screen.queryByTestId("chat-dropzone-overlay")).not.toBeInTheDocument();
  });

  test("ignores non-file drags and blocks default browser navigation when disabled", () => {
    const onAdd = vi.fn();
    const { rerender } = render(
      <AttachmentDropzone onAdd={onAdd} overlayLabel="Drop files here">
        <span>body</span>
      </AttachmentDropzone>,
    );
    const zone = screen.getByText("body").parentElement!;
    const textTransfer = { files: [], items: [], types: ["text/plain"] } as unknown as DataTransfer;
    fireEvent.dragEnter(zone, { dataTransfer: textTransfer });
    expect(screen.queryByTestId("chat-dropzone-overlay")).not.toBeInTheDocument();

    rerender(
      <AttachmentDropzone onAdd={onAdd} disabled overlayLabel="Drop files here">
        <span>body</span>
      </AttachmentDropzone>,
    );
    const dt = dataTransferOf([makeFile("report.pdf", "application/pdf")]);
    const dragOverEvent = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(dragOverEvent, "dataTransfer", { value: dt });
    zone.dispatchEvent(dragOverEvent);
    expect(dragOverEvent.defaultPrevented).toBe(true);
    expect(dt.dropEffect).toBe("none");
    expect(screen.queryByTestId("chat-dropzone-overlay")).not.toBeInTheDocument();
  });
});
