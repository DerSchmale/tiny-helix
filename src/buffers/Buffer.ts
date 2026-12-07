import {WebGPUContext} from "../WebGPUContext";
import {mapUndefined} from "../utils/mapUndefined";
import {padArrayBuffer} from "../utils/padArrayBuffer";
import {IBuffer} from "./IBuffer";

/**
 * Buffer usage flags re-exported from the WebGPU API for convenience.
 * Use these when constructing buffers with `BufferBuilder.withUsage()`.
 */
export enum BufferUsage {
    MapRead = 1,
    MapWrite = 2,
    CopySrc = 4,
    CopyDst = 8,
    Index = 16,
    Vertex = 32,
    Uniform = 64,
    Storage = 128,
    Indirect = 256,
    QueryResolve = 512
}

export enum TextureUsage {
    CopySrc = 1,
    CopyDst = 2,
    TextureBinding = 4,
    StorageBinding = 8,
    RenderAttachment = 16,
    TransientAttachment = 32
}

/**
 * Builder for creating GPU-backed buffers.
 *
 * Example:
 * const buf = new BufferBuilder(ctx)
 *   .withUsage(BufferUsage.Vertex | BufferUsage.CopyDst)
 *   .withData(new Float32Array([...]).buffer)
 *   .build();
 */
export class BufferBuilder {
    private _ctx: WebGPUContext;
    private _data?: ArrayBufferLike;
    private _size = 0;
    private _keepData = false;
    private _usage: number = 0;
    private _dataOffset: number = 0;

    constructor(ctx: WebGPUContext) {
        this._ctx = ctx;
    }

    /**
     * Add usage flags for the GPU buffer.
     */
    withUsage(usage: BufferUsage): this
    {
        this._usage |= usage;
        return this;
    }

    /**
     * Provide initial data for the buffer. If `keepOnCPU` is true the original
     * ArrayBuffer is stored in the resulting `Buffer.data` field for readback or
     * reuse.
     */
    withData(data: ArrayBufferLike, keepOnCPU: boolean = false, offset: number = 0, length: number = data.byteLength): this{
        this._data = data;
        // round to the nearest multiple of 4 bytes, as required by GPUBuffer.writeBuffer()
        this._size = length ?? (data.byteLength - offset);
        this._keepData = keepOnCPU;
        this._dataOffset = offset;
        this._usage |= BufferUsage.CopyDst;
        return this;
    }

    /**
     * Specify a size for the buffer, used when not providing data.
     */
    withSize(size: number): this
    {
        this._size = size;
        return this;
    }

    /**
     * Create the GPU buffer and upload any provided data.
     */
    build(): Buffer {
        const data = mapUndefined(this._data, data => padArrayBuffer(data, 4, this._dataOffset, this._size));
        if (this._keepData && data) {
            this._data = data;
        }
        this._size = data?.byteLength ?? this._size;
        const buffer = this._ctx.device.createBuffer({
            size: this._size,
            usage: this._usage
        });

        if (data) {
            this._ctx.device.queue.writeBuffer(buffer, 0, data);
        }

        return new Buffer(buffer, this._ctx, this._keepData ? this._data : undefined);
    }
}

/**
 * Lightweight wrapper around a GPUBuffer. Exposes the original CPU-side data
 * (when kept) and the underlying GPU buffer for low-level interop.
 */
export class Buffer implements IBuffer {
    readonly _inner: GPUBuffer;
    readonly data?: ArrayBufferLike;
    private _ctx: WebGPUContext;

    /**
     * Create a Buffer from an existing GPUBuffer.
     * @param inner The underlying GPUBuffer.
     * @param ctx The WebGPUContext
     * @param data Optional CPU-side copy of the buffer contents.
     */
    constructor(inner: GPUBuffer, ctx: WebGPUContext, data?: ArrayBufferLike) {
        this._inner = inner;
        this.data = data;
        this._ctx = ctx;
    }

    /** Size of the GPU buffer in bytes. */
    get size(): number { return this._inner.size; }

    uploadData()
    {
        if (!this.data) {
            console.warn("Buffer has no data to upload.");
            return;
        }

        this._ctx.device.queue.writeBuffer(this._inner, 0, this.data);
    }

    /**
     * Read the buffer contents back to the CPU. The buffer must have been created with
     * `BufferUsage.MapRead`. The range is mapped, copied into a new ArrayBuffer and unmapped
     * again, so the returned data remains valid after the call.
     * @param offset Byte offset to start reading from. Must be a multiple of 8.
     * @param size Number of bytes to read. Must be a multiple of 4. Defaults to the rest of the buffer.
     */
    async read(offset: number = 0, size: number = this.size - offset): Promise<ArrayBuffer>
    {
        if (!(this._inner.usage & BufferUsage.MapRead)) {
            throw new Error("Buffer.read() requires a buffer created with BufferUsage.MapRead.");
        }

        if (this._inner.mapState !== "unmapped") {
            throw new Error(`Buffer.read() called while the buffer is ${this._inner.mapState}.`);
        }

        await this._inner.mapAsync(GPUMapMode.READ, offset, size);
        try {
            return this._inner.getMappedRange(offset, size).slice(0);
        }
        finally {
            this._inner.unmap();
        }
    }

    _getBufferResource(): GPUBindingResource {
        return { buffer: this._inner };
    }
}