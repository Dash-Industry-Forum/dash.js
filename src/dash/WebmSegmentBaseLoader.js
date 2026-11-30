import EBMLParser from '../streaming/utils/EBMLParser.js';
import Constants from '../streaming/constants/Constants.js';
import FactoryMaker from '../core/FactoryMaker.js';
import FragmentRequest from '../streaming/vo/FragmentRequest.js';
import URLLoader from '../streaming/net/URLLoader.js';
import DashJSError from '../streaming/vo/DashJSError.js';

function WebmSegmentBaseLoader() {

    const context = this.context;

    let instance,
        logger,
        WebM,
        errHandler,
        dashMetrics,
        mediaPlayerModel,
        urlLoader,
        errors,
        baseURLController;

    function setup() {
        WebM = {
            EBML: {
                tag: 0x1A45DFA3,
                required: true
            },
            Segment: {
                tag: 0x18538067,
                required: true,
                SeekHead: {
                    tag: 0x114D9B74,
                    required: true
                },
                Info: {
                    tag: 0x1549A966,
                    required: true,
                    TimecodeScale: {
                        tag: 0x2AD7B1,
                        required: true,
                        parse: 'getMatroskaUint',
                        defaultValue: 1000000
                    },
                    Duration: {
                        tag: 0x4489,
                        required: true,
                        parse: 'getMatroskaFloat'
                    }
                },
                Tracks: {
                    tag: 0x1654AE6B,
                    required: true
                },
                Cues: {
                    tag: 0x1C53BB6B,
                    required: true,
                    CuePoint: {
                        tag: 0xBB,
                        required: true,
                        CueTime: {
                            tag: 0xB3,
                            required: true,
                            parse: 'getMatroskaUint'
                        },
                        CueTrackPositions: {
                            tag: 0xB7,
                            required: true,
                            CueTrack: {
                                tag: 0xF7,
                                required: true,
                                parse: 'getMatroskaUint'
                            },
                            CueClusterPosition: {
                                tag: 0xF1,
                                required: true,
                                parse: 'getMatroskaUint'
                            }
                        }
                    }
                }
            },
            Void: {
                tag: 0xEC,
                required: true
            }
        };
    }

    function initialize() {
        urlLoader = URLLoader(context).create({
            errHandler: errHandler,
            dashMetrics: dashMetrics,
            mediaPlayerModel: mediaPlayerModel,
            errors: errors
        });
    }

    function setConfig(config) {
        if (!config.baseURLController || !config.dashMetrics || !config.mediaPlayerModel || !config.errHandler) {
            throw new Error(Constants.MISSING_CONFIG_ERROR);
        }
        baseURLController = config.baseURLController;
        dashMetrics = config.dashMetrics;
        mediaPlayerModel = config.mediaPlayerModel;
        errHandler = config.errHandler;
        errors = config.errors;
        logger = config.debug.getLogger(instance);
    }

    function parseCues(ab) {
        let cues = [];
        let ebmlParser = EBMLParser(context).create({
            data: ab
        });
        let cue,
            cueTrack;

        ebmlParser.consumeTagAndSize(WebM.Segment.Cues);

        while (ebmlParser.moreData() &&
        ebmlParser.consumeTagAndSize(WebM.Segment.Cues.CuePoint, true)) {
            cue = {};

            cue.CueTime = ebmlParser.parseTag(WebM.Segment.Cues.CuePoint.CueTime);

            cue.CueTracks = [];
            while (ebmlParser.moreData() &&
            ebmlParser.consumeTag(WebM.Segment.Cues.CuePoint.CueTrackPositions, true)) {
                const cueTrackPositionSize = ebmlParser.getMatroskaCodedNum();
                const startPos = ebmlParser.getPos();
                cueTrack = {};

                cueTrack.Track = ebmlParser.parseTag(WebM.Segment.Cues.CuePoint.CueTrackPositions.CueTrack);
                if (cueTrack.Track === 0) {
                    throw new Error('Cue track cannot be 0');
                }

                cueTrack.ClusterPosition =
                    ebmlParser.parseTag(WebM.Segment.Cues.CuePoint.CueTrackPositions.CueClusterPosition);

                cue.CueTracks.push(cueTrack);

                // we're not interested any other elements - skip remaining bytes
                ebmlParser.setPos(startPos + cueTrackPositionSize);
            }

            if (cue.CueTracks.length === 0) {
                throw new Error('Mandatory cuetrack not found');
            }
            cues.push(cue);
        }

        if (cues.length === 0) {
            throw new Error('mandatory cuepoint not found');
        }
        return cues;
    }

    function parseSegments(data, segmentStart, segmentEnd, segmentDuration, timescale) {
        let duration,
            parsed,
            segments,
            i,
            len,
            start,
            end;

        parsed = parseCues(data);
        segments = [];

        // we are assuming one cue track per cue point
        // both duration and media range require the i + 1 segment
        // the final segment has to use global segment parameters
        for (i = 0, len = parsed.length; i < len; i += 1) {
            duration = 0;

            if (i < parsed.length - 1) {
                duration = parsed[i + 1].CueTime - parsed[i].CueTime;
            } else {
                duration = segmentDuration - parsed[i].CueTime;
            }

            start = parsed[i].CueTracks[0].ClusterPosition + segmentStart;

            if (i < parsed.length - 1) {
                end = parsed[i + 1].CueTracks[0].ClusterPosition + segmentStart - 1;
            } else {
                end = segmentEnd - 1;
            }

            // Plain record, see the equivalent comment in SegmentBaseLoader.getSegmentsForSidx().
            // media stays null. The request URL is resolved later from the BaseURL, this record
            // is not updated.
            segments.push({
                duration,
                startTime: parsed[i].CueTime,
                timescale,
                mediaRange: start + '-' + end,
                media: null
            });
        }

        logger.debug('Parsed cues: ' + segments.length + ' cues.');

        return segments;
    }

    function parseEbmlHeader(data, media, theRange, callback, loadMore) {
        if (!data || data.byteLength === 0) {
            callback(null);
            return;
        }
        let ebmlParser = EBMLParser(context).create({
            data: data
        });
        let duration,
            timecodeScale,
            segments,
            segmentEnd,
            segmentStart;
        let parts = theRange ? theRange.split('-') : null;
        let request = null;
        let info = {
            url: media,
            range: {
                start: parts ? parseFloat(parts[0]) : null,
                end: parts ? parseFloat(parts[1]) : null
            },
            request: request
        };

        logger.debug('Parse EBML header: ' + info.url);

        // skip over the header itself
        ebmlParser.skipOverElement(WebM.EBML);
        ebmlParser.consumeTag(WebM.Segment);

        // segments start here
        segmentEnd = ebmlParser.getMatroskaCodedNum();
        segmentEnd += ebmlParser.getPos();
        segmentStart = ebmlParser.getPos();

        // skip over any top level elements to get to the segment info
        while (ebmlParser.moreData() &&
        !ebmlParser.consumeTag(WebM.Segment.Info, true)) {
            if (!(ebmlParser.skipOverElement(WebM.Segment.SeekHead, true) ||
                ebmlParser.skipOverElement(WebM.Segment.Tracks, true) ||
                ebmlParser.skipOverElement(WebM.Segment.Cues, true) ||
                ebmlParser.skipOverElement(WebM.Void, true))) {
                throw new Error('no valid top level element found');
            }
        }

        const infoSize = ebmlParser.getMatroskaCodedNum();
        const infoEnd = ebmlParser.getPos() + infoSize;

        const bytes = new Uint8Array(data);
        // An EBML variable size integer is one byte longer per leading zero bit of its first byte
        const getVintLength = function (position) {
            return Math.clz32(bytes[position]) - 23;
        };
        // End of the ID and size of the element at position, Infinity if their length is not loaded
        const getElementHeaderEnd = function (position) {
            if (position >= data.byteLength) {
                return Infinity;
            }
            const sizeStart = position + getVintLength(position);
            return sizeStart < data.byteLength ? sizeStart + getVintLength(sizeStart) : Infinity;
        };

        // Duration and TimecodeScale can occur in either order within Info. Only the loaded part
        // of Info is parsed, the rest is loaded only if it is needed to find both of them: an
        // omitted TimecodeScale can only be told apart from one that is not loaded yet once all
        // of Info is available.
        while ((duration === undefined || timecodeScale === undefined) && ebmlParser.getPos() < infoEnd) {
            if (getElementHeaderEnd(ebmlParser.getPos()) > data.byteLength) {
                _loadRestOfInfo(loadMore, infoEnd);
                return;
            }

            let infoTag = ebmlParser.getMatroskaCodedNum(true);
            let infoElementSize = ebmlParser.getMatroskaCodedNum();
            const infoElementEnd = ebmlParser.getPos() + infoElementSize;

            if (infoElementEnd > infoEnd) {
                throw new Error('Element exceeds Info size');
            }

            const isValueNeeded = infoTag === WebM.Segment.Info.TimecodeScale.tag ||
                infoTag === WebM.Segment.Info.Duration.tag;
            if (isValueNeeded && infoElementEnd > data.byteLength) {
                _loadRestOfInfo(loadMore, infoEnd);
                return;
            }

            switch (infoTag) {
                case WebM.Segment.Info.TimecodeScale.tag:
                    // An empty element takes the default value (RFC 8794 clause 6.1)
                    timecodeScale = infoElementSize === 0
                        ? WebM.Segment.Info.TimecodeScale.defaultValue
                        : ebmlParser[WebM.Segment.Info.TimecodeScale.parse](infoElementSize);
                    if (timecodeScale === 0) {
                        throw new Error('TimecodeScale cannot be 0');
                    }
                    break;
                case WebM.Segment.Info.Duration.tag:
                    duration = ebmlParser[WebM.Segment.Info.Duration.parse](infoElementSize);
                    break;
                default:
                    ebmlParser.setPos(ebmlParser.getPos() + infoElementSize);
                    break;
            }
        }

        if (duration === undefined) {
            throw new Error('Duration not found in Info, it is needed for the last cue');
        }

        // Duration must be greater than 0 (RFC 9559 clause 5.1.2.10), an empty Duration reads as 0
        if (!Number.isFinite(duration) || duration <= 0) {
            throw new Error('Invalid Duration ' + duration);
        }

        // once we have what we need from segment info, we jump right to the
        // cues

        request = _getFragmentRequest(info);

        const timescale = 1000000000 / (timecodeScale ?? WebM.Segment.Info.TimecodeScale.defaultValue);

        const onload = function (response) {
            try {
                segments = parseSegments(response, segmentStart, segmentEnd, duration, timescale);
            } catch (e) {
                logger.error('Parse Error: Cues ' + info.url + ': ' + e.message);
                segments = null;
            }
            callback(segments);
        };

        const onloadend = function () {
            logger.error('Download Error: Cues ' + info.url);
            callback(null);
        };

        urlLoader.load({
            request: request,
            success: onload,
            error: onloadend
        });

        logger.debug('Perform cues load: ' + info.url + ' bytes=' + info.range.start + '-' + info.range.end);
    }

    function loadInitialization(representation, mediaType) {
        return new Promise((resolve) => {
            let request = null;
            let baseUrl = representation ? baseURLController.resolve(representation.path) : null;
            let initRange = representation ? representation.range.split('-') : null;
            let info = {
                range: {
                    start: initRange ? parseFloat(initRange[0]) : null,
                    end: initRange ? parseFloat(initRange[1]) : null
                },
                request: request,
                url: baseUrl ? baseUrl.url : undefined,
                init: true,
                mediaType: mediaType
            };

            logger.info('Start loading initialization.');

            request = _getFragmentRequest(info);

            const onload = function () {
                // note that we don't explicitly set rep.initialization as this
                // will be computed when all BaseURLs are resolved later
                resolve(representation);
            };

            const onloadend = function () {
                resolve(representation);
            };

            urlLoader.load({
                request: request,
                success: onload,
                error: onloadend
            });

            logger.debug('Perform init load: ' + info.url);
        });
    }

    function loadSegments(representation, mediaType, theRange) {
        return new Promise((resolve) => {
            let baseUrl = representation ? baseURLController.resolve(representation.path) : null;
            let media = baseUrl ? baseUrl.url : undefined;

            const onloadend = function () {
                resolve({
                    representation: representation,
                    error: new DashJSError(
                        errors.SEGMENT_BASE_LOADER_ERROR_CODE,
                        errors.SEGMENT_BASE_LOADER_ERROR_MESSAGE
                    )
                });
            };

            // first load the header, but preserve the manifest range so we can
            // load the cues after parsing the header
            // NOTE: we expect segment info to start in the first 8192 bytes. If it
            // continues beyond them, the header is loaded once more up to its end.
            const loadHeader = function (rangeEnd, isFirstLoad) {
                const info = {
                    bytesLoaded: 0,
                    bytesToLoad: rangeEnd + 1,
                    range: {
                        start: 0,
                        end: rangeEnd
                    },
                    request: null,
                    url: media,
                    init: false,
                    mediaType: mediaType,
                    representation
                };

                const request = _getFragmentRequest(info);

                logger.debug('Parsing ebml header');

                const onload = function (response) {
                    const onSegments = function (segments) {
                        resolve({
                            segments: segments,
                            representation: representation,
                            error: segments ? undefined : new DashJSError(
                                errors.SEGMENT_BASE_LOADER_ERROR_CODE,
                                errors.SEGMENT_BASE_LOADER_ERROR_MESSAGE
                            )
                        });
                    };
                    // the header is loaded again at most once, so a server that keeps
                    // returning too few bytes ends in an error instead of a loop
                    const loadMore = isFirstLoad ? function (infoEnd) {
                        loadHeader(infoEnd - 1, false);
                    } : undefined;

                    try {
                        parseEbmlHeader(response, media, theRange, onSegments, loadMore);
                    } catch (e) {
                        logger.error('Parse Error: EBML header ' + media + ': ' + e.message);
                        onloadend();
                    }
                };

                urlLoader.load({
                    request: request,
                    success: onload,
                    error: onloadend
                });
            };

            loadHeader(8192, true);
        });

    }


    function _loadRestOfInfo(loadMore, infoEnd) {
        if (!loadMore) {
            throw new Error('Info exceeds the loaded header data');
        }
        loadMore(infoEnd);
    }

    function _getFragmentRequest(info) {
        const request = new FragmentRequest();
        request.setInfo(info);
        return request;
    }

    function reset() {
        if (urlLoader) {
            urlLoader.abort();
            urlLoader = null;
        }
    }

    instance = {
        setConfig,
        initialize,
        loadInitialization,
        loadSegments,
        reset
    };

    setup();

    return instance;
}

WebmSegmentBaseLoader.__dashjs_factory_name = 'WebmSegmentBaseLoader';
export default FactoryMaker.getSingletonFactory(WebmSegmentBaseLoader);
