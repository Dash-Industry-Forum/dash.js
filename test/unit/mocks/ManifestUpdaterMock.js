import ManifestLoaderMock from './ManifestLoaderMock.js';

class ManifestUpdaterMock {
    constructor() {
        this.manifestLoader = new ManifestLoaderMock();
    }

    getManifestLoader() {
        return this.manifestLoader;
    }

    refreshManifest() {}

    requestRefresh() {}

    getIsUpdating() {}
}

export default ManifestUpdaterMock;
