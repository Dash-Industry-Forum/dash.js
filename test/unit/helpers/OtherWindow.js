// A copy of the bytes in an ArrayBuffer created in a same-origin iframe, as the browser creates the init data of an
// encrypted event for a video element in such an iframe. It is a valid ArrayBuffer, but `instanceof ArrayBuffer`
// is false for it in this window.
export function arrayBufferFromOtherWindow(bytes) {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const otherWindow = iframe.contentWindow;
    const buffer = new otherWindow.ArrayBuffer(bytes.byteLength);
    new otherWindow.Uint8Array(buffer).set(new Uint8Array(bytes));
    iframe.remove();
    return buffer;
}
