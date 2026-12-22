# Internationalization (i18n)

The API answers in the language the client asks for. 10 languages are included. You can change every text, add your own, or add a language by adding a file.

## Included Languages

| Code | Language |
|------|----------|
| `en_US` | English (default) |
| `de_DE` | German |
| `fr_FR` | French |
| `es_ES` | Spanish |
| `it_IT` | Italian |
| `pt_BR` | Portuguese (Brazil) |
| `tr_TR` | Turkish |
| `ar_SA` | Arabic |
| `ru_RU` | Russian |
| `ja_JP` | Japanese |

## How It Works

1. Translation files live in `locales/` as JSON (e.g., `locales/en_US.json`)
2. On startup, all locale files are loaded into memory
3. The `LanguageDict` singleton provides `get()` for lookups
4. Error messages and response helpers use the same system — and so can your own code (`request.getTranslation()`, `LanguageDict.get()`)

## Language Resolution

The user's language is determined per-request in this order:

1. **`lang` cookie** — If the client sets a `lang` cookie naming an allowed language (`de_DE`, `de-DE` or just `de`); anything else is ignored
2. **`Accept-Language` header** — Parsed with quality weights (e.g., `Accept-Language: de-DE,de;q=0.9,en;q=0.8`)
3. **Default** — `DEFAULT_LANGUAGE` (e.g. `de_DE`) when it is allowed and has a locale file, else the first language in `config/app.json` that has one

### Matching Logic

- **Exact match first:** `de-DE` → `de_DE`
- **Language family match:** `en-GB` → `en_US`, `de` → `de_DE` (matches the language prefix)

Message parameters that are objects are rendered as JSON (not `[object Object]`).

The resolved language is available as `request.language` in all routes.

## Translation Files

### File Format

```json
{
    "welcome": "Welcome",
    "greeting": "Hello {name}",
    "error_count": "Found {count} errors in {file}",
    "nested_example": "Click {{confirmButton}} to proceed"
}
```

### Parameter Interpolation

Use `{paramName}` for dynamic values:

```json
{
    "greeting": "Hello {name}",
    "items_count": "You have {count} items"
}
```

```typescript
LanguageDict.get('greeting', { name: 'Alice' }, 'en_US');
// => "Hello Alice"

LanguageDict.get('items_count', { count: 42 }, 'en_US');
// => "You have 42 items"
```

### Nested Translations

Use `{{key}}` to reference another translation key:

```json
{
    "confirm_button": "Confirm",
    "instruction": "Click {{confirm_button}} to proceed"
}
```

```typescript
LanguageDict.get('instruction', null, 'en_US');
// => "Click Confirm to proceed"
```

Nested translations are resolved recursively. Parameters are passed through to nested keys.

## Usage in Routes

### Translated Error Responses

All `ErrorResponse` instances are automatically translated:

```typescript
import { ErrorResponse } from './src/core/errors';

// This message key is looked up in the locale file
throw new ErrorResponse(400, 'missing_required_field', { field: 'email' });
```

The response is translated based on the request's language and also carries a
machine-readable `key` (the untranslated identifier) and the interpolation `data`:

English: `{ "status_code": 400, "message": "Missing required field", "key": "missing_required_field", "data": { "field": "email" } }`
German: `{ "status_code": 400, "message": "Pflichtfeld fehlt", "key": "missing_required_field", "data": { "field": "email" } }`

Clients should switch on `key` rather than parsing the localized `message`. If a key is
missing from the requested language, Rapidd falls back to the default language for that
key (and logs a warning in non-production); if it's missing everywhere, the raw key is
returned as the message.

### Reply Helpers

```typescript
// Translated error response
reply.sendError(400, 'invalid_credentials');

// Translated success response
reply.sendResponse(200, 'password_changed_successfully');
```

### Manual Translation

```typescript
fastify.get('/api/greeting', async (request, reply) => {
    // Use the request's resolved language
    const greeting = request.getTranslation('greeting', { name: 'Alice' });
    return { message: greeting };

    // Or specify a language explicitly
    const greetingDe = request.getTranslation('greeting', { name: 'Alice' }, 'de_DE');
});
```

### Direct API

```typescript
import { LanguageDict } from './src/core/i18n';

// Static method
const text = LanguageDict.get('welcome', null, 'de_DE');
// => "Willkommen"

// With parameters
const text = LanguageDict.get('greeting', { name: 'Alice' }, 'fr_FR');
// => "Bonjour Alice"

// Instance-based (backward compatible)
const dict = new LanguageDict('de_DE');
const text = dict.get('welcome');
```

## Usage in Your Own Content

Emails, PDFs or push notifications rendered by your app can use the same dictionaries:

```typescript
import { LanguageDict } from './src/core/i18n';

const subject = LanguageDict.get('welcome_subject', { name: user.name }, user.language);
```

## Adding a New Language

### 1. Create the locale file

```bash
cp locales/en_US.json locales/ko_KR.json
```

### 2. Translate all keys

Edit `locales/ko_KR.json` with Korean translations.

### 3. Add to config

In `config/app.json`:

```json
{
    "languages": [
        "en_US",
        "de_DE",
        "ko_KR"
    ]
}
```

### 4. Restart the server

Locale files are loaded once on startup. A restart is required for new files.

## Overriding Translations

To change a built-in translation, edit the corresponding locale file:

```json
{
    "record_not_found": "Sorry, we couldn't find what you're looking for"
}
```

All keys used by Rapidd's built-in error messages are in the default `en_US.json`. Translate them to customize error responses.

## LanguageDict API

### Static Methods

| Method | Description |
|--------|-------------|
| `LanguageDict.get(key, data?, language?)` | Get a translated string |
| `LanguageDict.initialize(path?, defaultLang?)` | Initialize (auto-called on startup) |
| `LanguageDict.getAvailableLanguages()` | List loaded language codes |
| `LanguageDict.getDictionary(language)` | Get entire dictionary for a language |
| `LanguageDict.hasLanguage(language)` | Check if a language is loaded |
| `LanguageDict.reload()` | Reload all dictionaries from disk |

### Missing Keys

When a key is not found in the requested language:
1. Falls back to the default language (`en_US`)
2. If still not found, returns the key itself

```typescript
LanguageDict.get('nonexistent_key', null, 'de_DE');
// => "nonexistent_key" (returned as-is)
```

## Built-in Translation Keys

Rapidd's core uses these translation keys (partial list):

| Key | Default (English) |
|-----|-------------------|
| `record_not_found` | Record not found |
| `no_permission` | No permission |
| `insufficient_permissions` | Insufficient permissions |
| `rate_limit_exceeded` | Rate limit exceeded |
| `invalid_sort_field` | Parameter sortBy '{sortBy}' is not a valid field of {modelName} |
| `invalid_filter_field` | Invalid filter field: {field} |
| `relation_not_exist` | Relation '{relation}' does not exist in {modelName} |
| `invalid_credentials` | Invalid credentials |
| `not_authenticated` | Not authenticated |
| `cors_blocked` | Blocked by CORS policy: {origin} |

See `locales/en_US.json` for the complete list.

## Limitations

- **Static loading** — Locale files are loaded once at startup. Adding new files or modifying existing ones requires a restart (or call `LanguageDict.reload()`)
- **No pluralization** — There's no built-in plural forms. Use conditional logic in templates or separate keys (`item_one`, `item_many`)
- **No gender support** — Parameter interpolation doesn't handle grammatical gender
- **Flat key structure** — Keys are flat strings, not nested objects. Use descriptive key names (e.g., `signUp_haveAnAccount`)

## Best Practices

1. **Use meaningful key names** — `user_not_found` is better than `error_1`. Keys appear in code and should be self-documenting
2. **Always provide `en_US` as fallback** — It's the default language and used when a key is missing in other languages
3. **Keep translations in sync** — When adding a new key, add it to all locale files
4. **Use parameters for dynamic content** — `"greeting": "Hello {name}"` instead of string concatenation
5. **Use nested translations** for repeated phrases — `{{confirmButton}}` avoids duplicating "Confirm" across multiple keys
6. **Set `Accept-Language` in API clients** — Mobile apps and SPAs should send the user's preferred language
