# Query API

What clients can ask your API for. Every model has the same endpoints and the same parameters: filter, sort, page through results, load related records, and pick fields. A user only ever gets what your [access rules](Access-Control.md) allow.

## Endpoints

For a model named `users`:

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/users` | List records (paginated) |
| `GET` | `/api/v1/users/:id` | Get single record |
| `POST` | `/api/v1/users` | Create record |
| `PATCH` | `/api/v1/users/:id` | Update record |
| `DELETE` | `/api/v1/users/:id` | Delete record |

### Nested Resources

For models with parent-child relationships (e.g., `post` has many `comment`):

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/post/:id/comment` | List child records |
| `GET` | `/api/v1/post/:id/comment/:subId` | Get single child record |
| `POST` | `/api/v1/post/:id/comment` | Create child record (parent ID injected) |
| `PATCH` | `/api/v1/post/:id/comment/:subId` | Update child record |
| `DELETE` | `/api/v1/post/:id/comment/:subId` | Delete child record |

The list is scoped to the parent on the server: a `?q=` filter can narrow it but never reach
another parent's records. Ids in the path are parsed by the key's type (see [Record Ids](#record-ids)).

## Query Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `q` | string | (none) | Filter expression (also accepted as `filter=`) |
| `include` | string | (none) | Relations to include |
| `fields` | string | (none) | Select specific fields |
| `limit` | number | `25` | Records per page (max: `API_RESULT_LIMIT`, default 500) |
| `offset` | number | `0` | Number of records to skip |
| `sort` | string | (none) | Sort as `field:order`, e.g. `sort=name:desc` (order defaults to `asc`) |
| `totalResults` | string | (none) | Set to `true` to include total count in response |

A parameter the endpoint doesn't know answers `400 unknown_query_parameter`. A filter outside `q` is the
usual reason, and the message says how to write it: `?status=done` → `?q=status=done`. Before, such a
parameter was ignored and the list came back unfiltered. Parameters your own code reads from
`request.query` are not affected as long as the route doesn't also call `parseListQuery()`; if it does, name
them there: `request.parseListQuery({ allow: ['since'] })`.

When `PAGINATION_MODE=page`, additional parameters are available:

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | `1` | Page number |
| `pageSize` | number | `25` | Records per page |

## Response Format

### List Response (offset mode)

```json
{
    "data": [
        { "id": 1, "name": "Alice", "email": "alice@example.com" },
        { "id": 2, "name": "Bob", "email": "bob@example.com" }
    ],
    "meta": {
        "total": 42,
        "count": 2,
        "limit": 25,
        "offset": 0,
        "hasMore": true
    }
}
```

The `total` field is only included when `totalResults=true` is passed in the query.

### List Response (page mode)

When `PAGINATION_MODE=page`:

```json
{
    "data": [ ... ],
    "meta": {
        "total": 42,
        "count": 10,
        "page": 1,
        "pageSize": 10,
        "totalPages": 5,
        "hasNextPage": true
    }
}
```

### Single Record Response

```json
{
    "id": 1,
    "name": "Alice",
    "email": "alice@example.com",
    "posts": [
        { "id": 10, "title": "Hello World" }
    ]
}
```

### Create and Update Responses

`POST` and `PATCH` answer with the record — its fields, without relations. `?include=` adds
relations, with the same names and access rules as on reads:

```
POST  /api/v1/posts?include=author
PATCH /api/v1/users/7?include=posts
```

### Nested Writes

A write may carry its relations — `POST /posts` with `{ tags: [...], comments: [...] }`, any depth.
Each nested item is held to its own model's rules (`canCreate`, the access, update and delete
rules, omitted and writable fields), in the same transaction. An item of a list relation is
treated by what it carries:

| Item | In a create (`POST`) | In an update (`PATCH`) |
|------|----------------------|------------------------|
| No key | created | created |
| Only its key | links the existing row — it moves under this parent, so it must be readable and updatable for the user, and its foreign key [writable](Access-Control.md#getwritablefields) | the same; a row whose key includes the parent's (a join row) is linked when there and created when not |
| Its key and data | created with that key (`409` when it is taken) — an autoincrement key is the database's when the item also links a relation (Prisma takes such a key only without one) | upserted — or only updated, when the user may not create it or it (or a row it creates) lacks what a new row needs |

- **The parent's part of a key comes from the parent.** For `org_members (org_id, user_ref)` under
  `PATCH /orgs/1`, `{ user_ref: 7, role: 'boss' }` is the member `1~7`. The foreign key back to the
  parent is the nesting's — a client's copy of it is ignored.
- **Foreign keys inside an item link** (`{ orders: [{ customer_id: 3 }] }`), held to the related
  model's access rule; a column several foreign keys share is completed from the parent.
- **A plain object for a to-one relation** is created in a create; in an update it updates the
  linked row (under the related update rule), or creates one when none is linked and the user
  may.
- Prisma's own operations (`{ tags: { connect: [...] } }`) work too — see
  [Access Control](Access-Control.md#raw-prisma-nested-writes).
- [Model middleware](Model-Middleware.md) runs for the request's model, not for the nested rows.

### Error Response

```json
{
    "status_code": 400,
    "message": "Invalid filter field: nonexistent",
    "key": "invalid_filter_field",
    "data": { "field": "nonexistent", "modelName": "users" }
}
```

- `message` is localized from the request's `Accept-Language` header.
- `key` is a stable machine-readable identifier — switch on it in clients instead of parsing the localized `message`.
- `data` holds the interpolation values used to build the message (field names, limits, hints). Absent when there are none.

---

## Filtering (`q`)

The `q` parameter accepts a comma-separated list of field-value filters.

### Basic Syntax

```
q=field=value
q=field1=value1,field2=value2
```

### String Filters

| Pattern | Prisma Equivalent | Example |
|---------|-------------------|---------|
| `field=value` | `{ equals: "value" }` | `q=name=Alice` |
| `field=%value%` | `{ contains: "value" }` | `q=name=%Ali%` |
| `field=value%` | `{ startsWith: "value" }` | `q=name=Ali%` |
| `field=%value` | `{ endsWith: "value" }` | `q=name=%ice` |
| `field=true` | `true` (boolean) | `q=isActive=true` |
| `field=false` | `false` (boolean) | `q=isActive=false` |

### Numeric Filters

| Operator | Prisma Equivalent | Example |
|----------|-------------------|---------|
| `field=42` | `{ equals: 42 }` | `q=age=42` |
| `field=gt:18` | `{ gt: 18 }` | `q=age=gt:18` |
| `field=gte:18` | `{ gte: 18 }` | `q=age=gte:18` |
| `field=lt:100` | `{ lt: 100 }` | `q=age=lt:100` |
| `field=lte:100` | `{ lte: 100 }` | `q=age=lte:100` |
| `field=eq:42` | `{ equals: 42 }` | `q=age=eq:42` |
| `field=ne:42` | `{ not: 42 }` | `q=age=ne:42` |
| `field=between:10;20` | `{ gte: 10, lte: 20 }` | `q=age=between:10;20` |

Decimal numbers are supported: `q=price=gt:9.99`, `q=score=between:1.5;3.7`

### Date/Time Filters

| Operator | Prisma Equivalent | Example |
|----------|-------------------|---------|
| `field=before:DATE` | `{ lt: DATE }` | `q=createdAt=before:2024-01-01` |
| `field=after:DATE` | `{ gt: DATE }` | `q=createdAt=after:2024-06-15` |
| `field=from:DATE` | `{ gte: DATE }` | `q=createdAt=from:2024-01-01` |
| `field=to:DATE` | `{ lte: DATE }` | `q=createdAt=to:2024-12-31` |
| `field=on:DATE` | `{ gte: start_of_day, lt: next_day }` | `q=createdAt=on:2024-06-15` |
| `field=between:D1;D2` | `{ gte: D1, lte: D2 }` | `q=createdAt=between:2024-01-01;2024-06-30` |

Date formats: `2024-01-01`, `2024-01-01T00:00:00`, `2024-01-01T12:30:00.000Z`

A **date-only** value means a calendar day: `on:2024-06-15` (and `createdAt=2024-06-15`) match
`[start of 2024-06-15, start of 2024-06-16)`, and `before:` / `from:` / ... use the start of the day.
Which instants a day covers depends on a timezone — `API_TIMEZONE` (IANA name, e.g.
`Europe/Berlin`) when set, otherwise the server's own. Set it in production so results don't
change with the host's timezone; DST days (23 h / 25 h) are handled. Values with a time
(`2024-06-15T10:00:00Z`) are exact instants and unaffected.

**`DATE` columns** (`DateTime @db.Date` — birthdays, due dates) hold calendar days without a time:
`birthday=2015-01-04` matches that day exactly, whatever the timezone.

### Array Filters (IN)

```
q=status=[active,pending]
q=id=[1,2,3]
```

Translates to Prisma `{ in: [...] }`. Array elements must be scalar values; array
length is capped at `MAX_FILTER_ARRAY_LENGTH` (default 1000).

When array items contain `%` wildcards, the field becomes its own OR group of `contains`
conditions. Each field's wildcard array is grouped independently, so
`q=name=[%a%,%b%],title=[%c%,%d%]` means **(name~a OR name~b) AND (title~c OR title~d)**
— not one flat OR across all four.

### Array Columns (PostgreSQL)

Scalar list columns (`tags String[]`) are tested by element:

```
q=tags=sale            # tags contains "sale"            → { has: "sale" }
q=tags=[sale,new]      # contains any of them            → { hasSome: [...] }
q=tags=not:sale        # does not contain "sale"
```

### Null Checks

| Pattern | Prisma Equivalent |
|---------|-------------------|
| `q=field=#NULL` | `{ field: null }` |
| `q=field=not:#NULL` | `{ field: { not: null } }` |

### Negation (`not:`)

Prefix any value with `not:` to negate it:

```
q=name=not:Alice                    # name != 'Alice'
q=status=not:[active,pending]       # status NOT IN ['active', 'pending']
q=age=not:between:10;20             # age NOT between 10 and 20
q=deletedAt=not:#NULL               # deletedAt IS NOT NULL
```

### Relation Filters

Filter on related model fields using dot notation:

```
q=posts.title=%Hello%               # Users whose posts contain "Hello"
q=company.country=Germany            # Users in German companies
q=posts.comments.author.name=Alice   # Deep nested filtering
```

For list relations (one-to-many), this generates Prisma `{ some: { ... } }`.

### ACL and Filtering

Fields hidden from the user by ACL `getOmitFields` **cannot be filtered or sorted on**
— otherwise a client could infer a restricted value by probing (e.g.
`q=balance=gt:100000`). Such conditions return `403 field_not_filterable`. The
system user bypasses this check. Additionally, the user's filter is always
AND-combined with the model's ACL access filter, so a filter can only narrow results
within the user's permitted scope — never widen it. Through a relation (`q=posts.title=%x%`,
`posts=#NULL`) only the related rows the user may read count; a model whose rule denies access
can't be filtered or sorted through (`403 field_not_filterable`).

### Combining Filters (implicit AND)

Multiple comma-separated conditions are AND-combined:

```
q=age=gt:18,status=active,name=%John%
```

Translates to:
```json
{
    "age": { "gt": 18 },
    "status": { "equals": "active" },
    "name": { "contains": "John" }
}
```

Repeating the parameter combines the filters with AND as well: `?q=status=active&q=role=admin`.

### Boolean Groups (`OR(...)` / `AND(...)`)

For explicit boolean logic beyond implicit AND, wrap conditions in `OR(...)` or
`AND(...)` groups. Groups are **nestable**, the operator keyword is
**case-insensitive** (`OR`, `or`, `And`, …), and each leaf is an ordinary condition —
so every operator above (wildcards, numeric/date operators, `not:`, `#NULL`, arrays,
relation paths) works inside a group.

```
q=OR(status=active,status=pending)
q=AND(age=gte:18,OR(status=active,role=admin))
```

`OR(status=active,status=pending)` translates to:
```json
{ "OR": [ { "status": { "equals": "active" } }, { "status": { "equals": "pending" } } ] }
```

Groups nest to any depth. This request:

```
q=OR(AND(OR(name=%max%,author.name=%Acme%),status=not:inactive),OR(status=active,name=%erika%))
```

means **((name~max OR author.name~Acme) AND status≠inactive) OR (status=active OR name~erika)** and translates to:

```json
{
  "OR": [
    {
      "AND": [
        { "OR": [ { "name": { "contains": "max" } }, { "author": { "name": { "contains": "Acme" } } } ] },
        { "status": { "not": { "equals": "inactive" } } }
      ]
    },
    { "OR": [ { "status": { "equals": "active" } }, { "name": { "contains": "erika" } } ] }
  ]
}
```

**Notes**

- A top-level list may mix bare conditions and groups; they combine with AND.
  `q=status=active,OR(role=admin,role=editor)` → `AND: [ {status}, {OR:[...]} ]`.
- Commas inside `[...]` arrays and nested groups are not treated as separators —
  `q=OR(id=[1,2,3],name=%x%)` keeps the array intact.
- Detection is by the leading `OR(` / `AND(` token, so a field value that merely
  contains those characters (`q=status=ORDER`) stays a plain condition.
- **Limits** (all return `400`): group nesting depth ≤ 10, total leaf conditions ≤
  `MAX_FILTER_CONDITIONS` (100), array length ≤ `MAX_FILTER_ARRAY_LENGTH` (1000).
  Empty groups (`OR()`) and unbalanced parentheses are rejected.
- Array elements must be scalars — structured JSON like `[{"gt":5}]` is rejected.

---

## Relations (`include`)

### Include All Relations

```
GET /api/v1/users?include=ALL
```

Loads all first-level relations. Does **not** load deep nested relations to avoid infinite loops.

### Include Specific Relations

```
GET /api/v1/users?include=posts
GET /api/v1/users?include=posts,profile
```

A name that is not a relation of the model answers `400 relation_not_exist`.

### Deep Nested Relations

Use dot notation for deeper levels:

```
GET /api/v1/users?include=posts.comments
GET /api/v1/users?include=posts.comments.author
GET /api/v1/users?include=posts.comments,posts.tags,profile
```

A path is at most 10 levels deep, and can't come back to a list it went through —
`include=posts.author.posts` from a user returns the same posts again for every post (400
`include_repeats_list`). A list straight under itself (`reports.reports`) loads.

### ACL on Relations

When ACL rules are defined for a related model:

- **`getAccessFilter`** is applied as a `where` clause on list relations
- **`getOmitFields`** removes fields from included relation data
- Relations where ACL returns `false` are silently excluded

See [Access Control](Access-Control.md) for details.

---

## Field Selection (`fields`)

Request only specific fields to reduce payload size.

### Basic Usage

```
GET /api/v1/users?fields=id,name,email
```

Returns only `id`, `name`, and `email` for each user.

### With Relations

Include relation fields using dot notation — the relation is included by itself:

```
GET /api/v1/users?fields=id,name,posts.title,posts.createdAt
```

`include=posts` as well is fine (the same result). A name that is not a relation of the model
answers `400 relation_not_exist`.

Returns:
```json
{
    "data": [
        {
            "id": 1,
            "name": "Alice",
            "posts": [
                { "title": "Hello", "createdAt": "2024-01-01T00:00:00.000Z" }
            ]
        }
    ]
}
```

### How It Works

When `fields` is specified, Rapidd switches from `include` + `omit` mode to `select` mode. This is a Prisma constraint — `select` and `include` cannot be used together at the same level.

- **Without `fields`**: Uses `include` for relations + `omit` for ACL-hidden fields
- **With `fields`**: Uses `select` for precise field picking, ACL `getOmitFields` is still respected (omitted fields are removed from the selection)

### Limitations

- When using `fields`, ACL `getOmitFields` still applies — omitted fields are excluded even if explicitly requested
- Self-referencing relations (e.g., `parent` -> same model) are handled up to 10 levels deep
- Field names must exist on the model or its relations — invalid fields throw a 400 error

---

## Sorting

### Basic Sort

Sort with a single `sort=field:order` parameter. The order is optional and defaults to `asc`.

```
GET /api/v1/users?sort=name          # name ascending
GET /api/v1/users?sort=createdAt:desc
```

### Nested Sort

Sort by a related (to-one) model's field using dot notation:

```
GET /api/v1/users?sort=profile.rating:desc
```

To-many relations can only be sorted by their count with `_count`:

```
GET /api/v1/users?sort=posts._count:desc
```

### Default Order

When `sort` is not provided, rows come in the order of the model's [key](#keys) — so offset
pages neither repeat nor skip rows. Pass `sort` for another order; rows that tie on it
(`sort=status`) come in key order too.

### Validation

- The field must be a valid scalar on the model (or a dot-notation path to a related scalar)
- The order must be `asc` or `desc`
- Fields hidden from the user by ACL `getOmitFields` cannot be sorted on (returns `403`)
- Invalid values return a 400 error with a translated message

> The legacy `sortBy` / `sortOrder` parameters answer `400 unknown_query_parameter`.

---

## Pagination

### Offset-Based (default)

```
GET /api/v1/users?limit=10&offset=0     # Page 1
GET /api/v1/users?limit=10&offset=10    # Page 2
GET /api/v1/users?limit=10&offset=20    # Page 3
```

### Page-Based

When `PAGINATION_MODE=page`:

```
GET /api/v1/users?page=1&pageSize=10    # Page 1
GET /api/v1/users?page=2&pageSize=10    # Page 2
```

### Limits

- Default `limit`/`pageSize`: 25
- Maximum `limit`: `API_RESULT_LIMIT` env var (default: 500)
- Values exceeding the max are clamped silently
- A negative or non-numeric `offset` counts as 0

### Total Count

By default, the `total` count is **not** included in list responses (for performance). Pass `totalResults=true` to include it:

```
GET /api/v1/users?totalResults=true
```

---

## Values in Requests and Responses

| Column type | In responses | In request bodies |
|-------------|--------------|-------------------|
| `BigInt` | a string (`"9007199254740993"` — JSON numbers lose precision past 2^53) | a number or a string |
| `Decimal` | a string, exact — without trailing zeros (`Decimal(10,2)` 12.30 is `"12.3"`) | a number or a string (a string keeps every digit) |
| `DateTime` | an ISO-8601 instant (`2024-06-15T10:00:00.000Z`) | an ISO-8601 instant, or a date-only `2024-06-15`: the start of that day in `API_TIMEZONE` (else the server's timezone) |
| `DateTime @db.Date` | midnight UTC of the day (`2015-01-04T00:00:00.000Z`) | `2015-01-04` (or an instant) |
| `Json` | the JSON value | any JSON value (`null`: JSON's null — `q=field=#NULL` matches it and the database's NULL) |

MariaDB `JSON` columns are introspected by Prisma as long text (`String`) — the setup wizard types
them `Json` when it reads the database, or on request for a schema read before (see
[Setup](Setup.md#json-columns-on-mariadb)). Typed `String`, they arrive and leave as strings.

## Record Ids

Ids in the URL (`/:id`, `/:subId`, composite keys) are parsed by the key's type from the Prisma
schema before any query runs. A value that doesn't fit is a `400 invalid_id` instead of a
database error or a silently different record:

| Key type | Accepted | Rejected |
|----------|----------|----------|
| `Int` | `42`, `-7` | `abc`, `12abc`, `1.5`, values past 2^53 |
| `BigInt` | any integer, exactly (`9007199254740993`) | `1e3`, `abc` |
| `Float` / `Decimal` | `19.99` (Decimal keeps every digit) | `abc` |
| `String @db.Uuid` | UUIDs in any form PostgreSQL accepts | `not-a-uuid` |
| `DateTime` | ISO 8601: `2026-10-15`, `2026-10-15T08:30:00Z`, `…+02:00` — without a zone, UTC | `10`, other formats |

## Keys

A row is addressed by its model's key: its `@id` / `@@id` — or, for a model without one, its
unique of required fields (`@unique`, else `@@unique`). `prisma db pull` makes such models from
tables with a unique index but no primary key; their `/:id` is that unique value
(`/api/v1/settings/theme`). The key also sets the [default order](#default-order).

### Composite Keys

A key of several fields — two, three or more — is written with tildes (`~`):

```
GET /api/v1/post_tags/post12~tag34
PATCH /api/v1/post_tags/post12~tag34
DELETE /api/v1/post_tags/post12~tag34
```

Values are mapped to fields in the key's order from the Prisma schema; `/readings/s1~2026-10-15~3`
addresses `@@id([sensor, day, slot])`. A value can't contain `~` itself — such a row is
reached through a list filter (`?q=key=x~y`) instead of its `/:id`.

### Type Coercion

Each part is parsed by its field's type, as described in [Record Ids](#record-ids). A compound
key with a custom name (`@@id([a, b], name: "pk")`) is addressed the same way.

---

## Error Handling

Errors are handled centrally: thrown `ErrorResponse`s and Prisma errors are mapped to
HTTP responses (with the `status_code` / `message` / `key` / `data` shape shown above)
by the framework's global error handler — generated routes don't need `try/catch`.

| Scenario | Status | Message Key |
|----------|--------|-------------|
| A parameter the endpoint doesn't know | 400 | `unknown_query_parameter` |
| A filter outside `q` (`?status=done`) | 400 | `filter_outside_q` |
| A condition in `q` without a value (`q=status`) | 400 | `invalid_filter_condition` |
| Unknown field in `fields` | 400 | `invalid_field` |
| Invalid filter field | 400 | `invalid_filter_field` |
| Filtering/sorting a restricted field | 403 | `field_not_filterable` |
| Filtering a relation by scalar (no FK) | 400 | `cannot_filter_relation_directly` |
| Unknown relation in a filter path, `include` or `fields` | 400 | `relation_not_exist` |
| Invalid sort field | 400 | `invalid_sort_field` |
| Invalid filter value for the field type | 400 | `invalid_filter_value` |
| Invalid date format | 400 | `invalid_date_format` |
| `between:` with < 2 values | 400 | `between_requires_two_values` |
| Empty boolean group `OR()` | 400 | `empty_filter_group` |
| Unbalanced parentheses/brackets | 400 | `unbalanced_filter_group` |
| Boolean groups nested too deep | 400 | `filter_group_too_deep` |
| Too many filter conditions | 400 | `too_many_filter_conditions` |
| Filter relation path too deep | 400 | `filter_path_too_deep` |
| Filter array too large | 400 | `filter_array_too_large` |
| Id doesn't fit the key's type | 400 | `invalid_id` |
| Record not found | 404 | `record_not_found` |
| No permission | 403 | `no_permission` |
| Update / delete of a row the user's rule leaves out | 403 | `no_permission_to_update` / `no_permission_to_delete` |
| Unique constraint violated | 409 | `duplicate_entry` (names the model, fields and values) |
| A foreign key links to a row that doesn't exist, or that the user may not read | 404 | `required_records_not_found` |
| A composite foreign key with some of its columns | 400 | `incomplete_foreign_key` |
| A required foreign key null, or missing from a create | 400 | `foreign_key_required` |
| Unlinking a foreign key that shares a column, in a request that links another | 400 | `foreign_key_unlink_conflict` |
| A BigInt sent as a JSON number past 2^53 (digits lost) | 400 | `unsafe_integer` |
| Delete blocked by rows that reference it | 400 | `foreign_key_constraint_failed` |
| Check constraint violated | 400 | `database_constraint_failed` |
| Value too long / out of range / invalid | 400 | `value_too_long` / `value_out_of_range` / `invalid_value` |
| Invalid request body (type, missing field) | 400 | `data_validation_error` — `message` says which field and why, `data.field` names it |
| A row-level security policy refuses a write | 403 / 404 | `no_permission` (insert) / `required_records_not_found` (update, delete) |
| Deadlock / serialization failure | 409 | `transaction_write_conflict` |

All Prisma errors are caught and mapped to appropriate HTTP status codes (P2000–P2034, and the
database errors Prisma 7.10 reports as P2039).

---

## Best Practices

1. **Use `fields` for mobile/bandwidth-sensitive clients** - Reduces payload dramatically for models with many columns
2. **Avoid `include=ALL` in production** - Be explicit about which relations you need to avoid over-fetching
3. **Use `totalResults=true` only when needed** - The count query adds overhead; skip it for infinite scroll UIs
4. **Combine filters** - `q=status=active,createdAt=after:2024-01-01` is more efficient than making two queries
5. **Filter on indexed columns** - Rapidd passes filters directly to Prisma/database; indexes matter for performance
6. **Prefer `between:` for date ranges** - More readable and generates optimal Prisma queries
7. **Reach for `OR(...)`/`AND(...)` only when implicit AND isn't enough** - Comma-separated conditions cover most cases; boolean groups are for genuine OR logic and mixed precedence
8. **Keep boolean groups shallow on large tables** - Deeply nested OR across relations can produce slow query plans; the depth (10) and condition (100) caps bound the worst case, and can be lowered via `MAX_FILTER_CONDITIONS`
