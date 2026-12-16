/**
 * The copyright in this software is being made available under the BSD License,
 * included below. This software may be subject to other third party and contributor
 * rights, including patent rights, and no such rights are granted under this license.
 *
 * Copyright (c) 2013, Dash Industry Forum.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *  * Redistributions of source code must retain the above copyright notice, this
 *  list of conditions and the following disclaimer.
 *  * Redistributions in binary form must reproduce the above copyright notice,
 *  this list of conditions and the following disclaimer in the documentation and/or
 *  other materials provided with the distribution.
 *  * Neither the name of Dash Industry Forum nor the names of its
 *  contributors may be used to endorse or promote products derived from this software
 *  without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS AS IS AND ANY
 *  EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 *  WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
 *  IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
 *  INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
 *  NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 *  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 *  WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 *  ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 */
/**
 * @class
 * @ignore
 */
class IsoBox {
    /**
     * @param {object} boxData - A box that BoxParser returns: a box of @svta/cml-iso-bmff. A top box also has its
     * offset and its size.
     */
    constructor(boxData) {
        this.offset = boxData.offset;
        this.type = boxData.type;
        this.size = boxData.size;
        this.boxes = [];
        if (boxData.boxes) {
            for (let i = 0; i < boxData.boxes.length; i++) {
                this.boxes.push(new IsoBox(boxData.boxes[i]));
            }
        }
        this.isComplete = !boxData.incomplete;

        switch (boxData.type) {
            case 'sidx':
                this.timescale = boxData.timescale;
                this.earliest_presentation_time = boxData.earliestPresentationTime;
                this.first_offset = boxData.firstOffset;
                this.references = boxData.references;
                if (boxData.references) {
                    this.references = [];
                    for (let i = 0; i < boxData.references.length; i++) {
                        let reference = {
                            reference_type: boxData.references[i].referenceType,
                            referenced_size: boxData.references[i].referencedSize,
                            subsegment_duration: boxData.references[i].subsegmentDuration
                        };
                        this.references.push(reference);
                    }
                }
                break;
            case 'emsg':
                this.id = boxData.id;
                this.version = boxData.version === 1 ? 1 : 0;
                this.value = boxData.value;
                this.timescale = boxData.timescale;
                this.scheme_id_uri = boxData.schemeIdUri;
                this.presentation_time_delta = boxData.version === 1
                    ? boxData.presentationTime
                    : boxData.presentationTimeDelta;
                this.event_duration = boxData.eventDuration;
                this.message_data = boxData.messageData;
                break;
            case 'mdhd':
                this.timescale = boxData.timescale;
                break;
            case 'mfhd':
                this.sequence_number = boxData.sequenceNumber;
                break;
            case 'subs':
                if (boxData.entries) {
                    this.entry_count = boxData.entries.length;
                    this.entries = [];
                    for (let i = 0; i < boxData.entries.length; i++) {
                        let subsamples = boxData.entries[i].subsamples;
                        let entry = {
                            sample_delta: boxData.entries[i].sampleDelta,
                            subsample_count: subsamples.length,
                            subsamples: []
                        };
                        for (let j = 0; j < subsamples.length; j++) {
                            entry.subsamples.push({
                                subsample_size: subsamples[j].subsampleSize,
                                subsample_priority: subsamples[j].subsamplePriority,
                                discardable: subsamples[j].discardable,
                                codec_specific_parameters: subsamples[j].codecSpecificParameters
                            });
                        }
                        this.entries.push(entry);
                    }
                }
                break;
            case 'tfhd':
                this.base_data_offset = boxData.baseDataOffset;
                this.sample_description_index = boxData.sampleDescriptionIndex;
                this.default_sample_duration = boxData.defaultSampleDuration;
                this.default_sample_size = boxData.defaultSampleSize;
                this.default_sample_flags = boxData.defaultSampleFlags;
                this.flags = boxData.flags;
                break;
            case 'tfdt':
                this.version = boxData.version;
                this.baseMediaDecodeTime = boxData.baseMediaDecodeTime;
                this.flags = boxData.flags;
                break;
            case 'trun':
                // A trun box with no field per sample has the number of samples in sampleCount, and no samples list
                this.sample_count = boxData.samples ? boxData.samples.length : boxData.sampleCount;
                this.first_sample_flags = boxData.firstSampleFlags;
                this.data_offset = boxData.dataOffset;
                this.flags = boxData.flags;
                if (this.sample_count !== undefined) {
                    this.samples = [];
                    for (let i = 0, ln = this.sample_count; i < ln; i++) {
                        let sample = boxData.samples ? {
                            sample_size: boxData.samples[i].sampleSize,
                            sample_duration: boxData.samples[i].sampleDuration,
                            sample_composition_time_offset: boxData.samples[i].sampleCompositionTimeOffset
                        } : {};
                        this.samples.push(sample);
                    }
                }
                break;
            case 'prft':
                this.version = boxData.version;
                this.reference_track_ID = boxData.referenceTrackId;
                this.ntp_timestamp_sec = boxData.ntpTimestampSec;
                this.ntp_timestamp_frac = boxData.ntpTimestampFrac;
                this.media_time = boxData.mediaTime;
                this.flags = boxData.flags;
                break;
        }
    }

    getChildBox(type) {
        for (let i = 0; i < this.boxes.length; i++) {
            if (this.boxes[i].type === type) {
                return this.boxes[i];
            }
        }
    }

    getChildBoxes(type) {
        let boxes = [];
        for (let i = 0; i < this.boxes.length; i++) {
            if (this.boxes[i].type === type) {
                boxes.push(this.boxes[i]);
            }
        }
        return boxes;
    }

}

export default IsoBox;
