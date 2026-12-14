// Copies of bytes in an ArrayBuffer or Uint8Array created in a same-origin iframe, as the browser creates the init
// data of an encrypted event for a video element in such an iframe. They are valid, but `instanceof ArrayBuffer`
// and `instanceof Uint8Array` are false for them in this window.
function inOtherWindow(create) {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const result = create(iframe.contentWindow);
    iframe.remove();
    return result;
}

export function arrayBufferFromOtherWindow(bytes) {
    return inOtherWindow((otherWindow) => {
        const buffer = new otherWindow.ArrayBuffer(bytes.byteLength);
        new otherWindow.Uint8Array(buffer).set(new Uint8Array(bytes));
        return buffer;
    });
}

export function uint8ArrayFromOtherWindow(bytes) {
    return inOtherWindow((otherWindow) => otherWindow.Uint8Array.from(bytes));
}
