# File Uploads

Accept images, documents or any other files in your own routes. You say which types and sizes are allowed, and everything else is refused. The plugin is included but not active until you register it.

## Setup

Register the upload plugin on your Fastify instance or a specific route scope:

```typescript
import { uploadPlugin } from './src/plugins/upload';

// Register globally
await app.register(uploadPlugin, {
    maxFileSize: 10 * 1024 * 1024, // 10MB
    allowedTypes: 'images',
});

// Or register on a specific route scope
app.register(async (scope) => {
    await scope.register(uploadPlugin, {
        maxFileSize: 50 * 1024 * 1024, // 50MB
        allowedTypes: 'documents',
    });

    scope.post('/upload', async (request, reply) => {
        const file = await request.uploadFile();
        // ...
    });
});
```

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `maxFileSize` | number | `10485760` (10MB) | Maximum file size in bytes |
| `maxFiles` | number | `10` | Maximum number of files per request |
| `allowedTypes` | string or AllowedType[] | `'all'` | Type preset or custom MIME types |
| `tempDir` | string | `temp/uploads/` | Temporary directory for uploaded files |
| `preserveExtension` | boolean | `true` | Keep original file extension when saving |

## Type Presets

Built-in presets for common file types:

### `'images'`
| MIME Type | Extensions |
|-----------|------------|
| `image/jpeg` | `.jpg`, `.jpeg` |
| `image/png` | `.png` |
| `image/gif` | `.gif` |
| `image/webp` | `.webp` |
| `image/svg+xml` | `.svg` |

### `'documents'`
| MIME Type | Extensions |
|-----------|------------|
| `application/pdf` | `.pdf` |
| `text/plain` | `.txt` |
| `application/msword` | `.doc` |
| `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | `.docx` |
| `application/vnd.ms-excel` | `.xls` |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | `.xlsx` |
| `text/csv` | `.csv` |

### `'media'`
| MIME Type | Extensions |
|-----------|------------|
| `image/jpeg` | `.jpg`, `.jpeg` |
| `image/png` | `.png` |
| `image/gif` | `.gif` |
| `image/webp` | `.webp` |
| `video/mp4` | `.mp4` |
| `video/webm` | `.webm` |
| `audio/mpeg` | `.mp3` |
| `audio/wav` | `.wav` |

### `'all'`
Accepts any file type (no MIME validation).

### Custom Types

Define your own allowed types:

```typescript
await app.register(uploadPlugin, {
    allowedTypes: [
        { mime: 'application/pdf', extensions: ['.pdf'] },
        { mime: 'image/png', extensions: ['.png'] },
        { mime: 'application/zip', extensions: ['.zip'] },
    ],
});
```

## Single File Upload

```typescript
app.post('/upload', async (request, reply) => {
    const file = await request.uploadFile();

    if (!file) {
        return reply.sendError(400, 'no_file_uploaded');
    }

    console.log(file.originalName); // 'photo.jpg'
    console.log(file.mimetype);     // 'image/jpeg'
    console.log(file.size);         // 245760
    console.log(file.extension);    // '.jpg'
    console.log(file.tempPath);     // '/path/to/temp/uuid-photo.jpg'

    // Save to permanent location
    const savedPath = await file.saveTo('./uploads/images');
    // savedPath: '/abs/path/uploads/images/uuid.jpg'

    return { path: savedPath, size: file.size };
});
```

## Multiple File Upload

```typescript
app.post('/upload-many', async (request, reply) => {
    const files = await request.uploadFiles();

    if (files.length === 0) {
        return reply.sendError(400, 'no_files_uploaded');
    }

    const saved = await Promise.all(
        files.map(async (file) => ({
            original: file.originalName,
            path: await file.saveTo('./uploads'),
            size: file.size,
        }))
    );

    return { files: saved };
});
```

## UploadedFile Object

| Property | Type | Description |
|----------|------|-------------|
| `fieldname` | string | Form field name |
| `filename` | string | Generated filename (UUID-based) |
| `originalName` | string | Original uploaded filename |
| `mimetype` | string | MIME type |
| `size` | number | File size in bytes |
| `tempPath` | string | Absolute path to temporary file |
| `extension` | string | File extension (e.g., `.jpg`) |
| `saveTo(dir)` | function | Move file to permanent directory |

### `saveTo(destination)`

Moves the file from the temp directory to a permanent location:

```typescript
const finalPath = await file.saveTo('./uploads/avatars');
```

- `destination` can be relative (resolved from `process.cwd()`) or absolute
- Creates the destination directory if it doesn't exist
- Generates a new UUID filename (preserves extension if `preserveExtension` is `true`)
- Returns the absolute path to the saved file

## Security Validations

### MIME Type Validation

Files are validated against the allowed types. Both the MIME type and extension must match:

```typescript
// This will be rejected if allowedTypes is 'images':
// - File with .exe extension
// - File with image/jpeg MIME but .txt extension (MIME-extension mismatch)
```

### Filename Validation

Filenames containing `..`, `/`, or `\` are rejected to prevent directory traversal attacks.

### Size Limit

Files exceeding `maxFileSize` are rejected during streaming — the upload is aborted before the full file is received. Error message: `File size exceeds limit of {limit}MB`.

### File Count Limit

Requests with more than `maxFiles` files are rejected by `@fastify/multipart`.

## Non-Multipart Requests

The `uploadFile()` and `uploadFiles()` methods are always available on the request. When the request is not `multipart/form-data`:

- `uploadFile()` returns `null`
- `uploadFiles()` returns `[]`

This means you don't need to check the content type before calling these methods.

## Temporary Files

Uploaded files are first saved to the temp directory (`temp/uploads/` by default):

- Temp directory is created automatically if it doesn't exist
- Files get a UUID prefix: `a1b2c3d4-original-name.jpg`
- After calling `saveTo()`, the temp file is **moved** (not copied)
- Temp files that are never `saveTo()`'d remain in the temp directory — implement periodic cleanup

## Example: Avatar Upload with Validation

```typescript
import { uploadPlugin } from './src/plugins/upload';
import { ErrorResponse } from './src/core/errors';

app.register(async (scope) => {
    await scope.register(uploadPlugin, {
        maxFileSize: 2 * 1024 * 1024, // 2MB
        allowedTypes: 'images',
    });

    scope.put('/users/:id/avatar', async (request, reply) => {
        fastify.requireAuth(request);

        const file = await request.uploadFile();
        if (!file) {
            throw new ErrorResponse(400, 'no_file_uploaded');
        }

        // Only allow JPEG and PNG
        if (!['image/jpeg', 'image/png'].includes(file.mimetype)) {
            throw new ErrorResponse(400, 'file_type_not_allowed', { mimetype: file.mimetype });
        }

        const savedPath = await file.saveTo('./uploads/avatars');

        // Update user record with avatar path
        const userId = (request.params as any).id;
        // ... update database

        return { avatarUrl: `/static/avatars/${path.basename(savedPath)}` };
    });
});
```

## Limitations

- **No image processing** — Resize, crop, and optimize externally (e.g., sharp)
- **No cloud storage integration** — `saveTo()` writes to the local filesystem. For S3, GCS, etc., read the temp file and upload manually
- **No progress tracking** — No upload progress events
- **Single temp directory** — All uploads go to the same temp directory regardless of route

## Best Practices

1. **Always validate MIME types** — Never trust client-provided content types alone. Use specific type presets
2. **Set appropriate size limits** — 10MB default is generous. Set per-route based on expected uploads
3. **Clean up temp files** — Implement a cron job or startup routine to delete old files in `temp/uploads/`
4. **Serve uploaded files via a CDN or static server** — Don't serve directly from the temp directory
5. **Use `preserveExtension: true`** (default) — Helps with content-type detection when serving files later
6. **Scope the upload plugin** to specific routes — Don't register globally unless all routes need upload support
