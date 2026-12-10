# REST API Design Guideline

## Introduction

This document provides guidelines for designing and implementing HTTP APIs from a technical perspective. For a consistent user experience, consider business-driven structuring and domain alignment alongside these technical guidelines.

## Requirements Language

The key words “**MUST**”, “**MUST NOT**”, “**REQUIRED**”, “**SHALL**”, “**SHALL NOT**”, “**SHOULD**”, “**SHOULD NOT**”, “**RECOMMENDED**”, “**NOT RECOMMENDED**”, “**MAY**”, and “**OPTIONAL**” in this document are to be interpreted as described in BCP 14 [RFC2119](https://datatracker.ietf.org/doc/html/rfc2119) + [RFC8174](https://datatracker.ietf.org/doc/html/rfc8174) when, and only when, they appear in all capitals, as shown here.

## Terms

The following are the most important terms used in this document.

* **Resource** - any web-based concept that can be referenced by a unique identifier.  
* **Resource Collections** - a set of resources, e.g. _Companies_ is the collection of _Company_ resources.  
* **URI** (Uniform Resource Identifier) - a sequence of characters with particular syntax rules [RFC3986](https://datatracker.ietf.org/doc/html/rfc3986) that uniquely identifies a resource. URL (Uniform Resource Locator) is a subset of URI.  
* **REST** (Representational State Transfer) - a software architectural style created to describe the design and guide the development of the architecture for the World Wide Web.  
* **RESTful or REST API** - a web-based API that follows all [REST architectural constraints](https://en.wikipedia.org/wiki/REST#Architectural_constraints).  
* **REST-like API** - a web-based API that only partially follows the [REST architectural constraints](https://en.wikipedia.org/wiki/REST#Architectural_constraints), for example follows uniform interface rules but not HTTP verb rules.  

## API approach

REST API style SHOULD be followed. The optional Code on demand and [HATEOAS](https://en.wikipedia.org/wiki/HATEOAS) SHOULD NOT be used and MUST be avoided. That technically makes these APIs REST-like, though they are referred to as REST APIs below.

All **PUBLIC APIs** MUST follow a design-first approach and be carefully reviewed and approved. One of the latest versions of the [OpenAPI Specification](https://github.com/OAI/OpenAPI-Specification/tree/main/versions) SHOULD be used.

All **NEW APIs** MUST follow this REST API Design specification. This applies to internal and in-cluster APIs.

All **old APIs** are RECOMMENDED to adjust to comply with this REST API Design specification for a unified design.

All APIs SHOULD have their OpenAPI specifications published to a central API portal or catalog where available.

Common approaches, parameters, schemas, and error definitions SHOULD be shared and reused across API specifications.

# API Design

## URIs

`/api` SHOULD be used as prefix for API endpoints:

> ✅GOOD: `https://example.com/api/users`  
> ❌BAD: `https://example.com/users`  

`/internal/api` SHOULD be used as prefix for internal API endpoints - endpoints that are used for internal communication and go through a gateway.

`/in-cluster/api` SHOULD be used as prefix for in-cluster communication API endpoints - endpoints that are used for internal communication and do not go through a gateway.

Only resources and resource collections that can be used independently MUST be used at the top level (after `/api`):

> ✅GOOD: `https://example.com/api/users/{userId}/badges`  
> ❌BAD: `https://example.com/api/user-badges/{userId}`  

Lowercase letters SHOULD be preferred in URI paths. Camel case (`camelCase`) MAY be used for query parameters.
For multi-word resource names hyphens (`-`) SHOULD be used to improve the readability of URIs. Underscores (`_`) SHOULD NOT be used in URIs:

> ✅GOOD: `https://example.com/api/generated-contracts?sortBy=CreatedAt`  
> ❌BAD: `https://example.com/api/GeneratedContracts?Sort-By=Created_At`  

A plural noun should be used for collection names:

> ✅GOOD: `https://example.com/api/users/{userId}`  
> ❌BAD: `https://example.com/api/user/{userId}`  

A singular noun should be used for resource names:

> ✅GOOD: `https://example.com/api/users/{userId}/active-passport`  
> ❌BAD: `https://example.com/api/users/{userId}/active-passports`  

A verb or verb phrase should be used for actions:

> ✅GOOD:  
> `https://example.com/api/users/{userId}/reset-password`  
> `https://example.com/api/users/{userId}/password/reset`  
> ❌BAD:  
> `https://example.com/api/users/{userId}/password-reset`  

CRUD function names SHOULD NOT be used in URIs:

> ✅GOOD:  
> DELETE `https://example.com/api/users`  
> ❌BAD:  
> POST `https://example.com/user/create`  
> GET `/deleteUser?id=1234`  
> GET `/deleteUser/1234`  
> DELETE `/deleteUser/1234`  
> POST `/users/1234/delete`  

The query component of a URI MAY be used to filter, sort, group and paginate collections:

> `/users?role=admin&sortBy=createdAt&take=50&skip=100`
> `/users?role=admin&sortBy=-createdAt&take=50&ct=ContinuationToken`

## HTTP Methods / Verbs

**GET** and **POST** MUST NOT be used to tunnel other request methods:

> ❌BAD:  
> POST `https://example.com/user/create`  
> GET `/deleteUser?id=1234`  
> GET `/deleteUser/1234`  
> DELETE `/deleteUser/1234`  
> POST `/users/1234/delete`  

**GET** MUST be used to retrieve a representation of a resource.

**GET** MUST NOT modify resources' states.

**GET** for resource collections SHOULD have pagination support. See Pagination section below.

**HEAD** SHOULD be used to retrieve response headers.

**PUT** MUST be used for idempotent actions.

> **Idempotent action** - an action executing of which leads to the same state or result. For example updating resource name is mostly and should be an idempotent action.

**PUT** MUST be used to create and update single non-collection resources. For example an active passport of a user SHOULD be created with **PUT**:

> ✅GOOD: PUT `https://example.com/api/users/{userId}/active-passport`  
> ❌BAD: POST `https://example.com/api/users/{userId}/active-passport`  

**PUT** MUST be used to update mutable resources, including resources in a collection:

> ✅GOOD: PUT `https://example.com/api/users/{userId}`  
> ❌BAD: POST `https://example.com/api/users/{userId}`  

**POST** MUST be used for non-idempotent actions.

> **Non-idempotent action** - an action executing of which may lead to a different state or result. For example adding an item to a collection causes the collection to grow, so each call results in a new length and number of items.

**POST** MUST be used to create a new resource in a collection.

**POST** MUST be used to execute actions:

> ✅GOOD:  
> POST `https://example.com/api/users/{userId}/password/reset`  
> ❌BAD:  
> GET `https://example.com/api/users/{userId}/password/reset`  
> PUT `https://example.com/api/users/{userId}/password/reset`  

**DELETE** MUST be used to remove a resource from its parent.

**OPTIONS** SHOULD be used to retrieve metadata that describes a resource’s available interactions.

**PATCH** MAY be used for partial resource update. PATCH body MAY contain zero or more properties of a target resource and should update only them. PATCH MUST NOT create a resource.

## Response Status Codes

### 2xx (Success category)

* 200 (“OK”) SHOULD be used to indicate nonspecific success.
* 200 (“OK”) MUST NOT be used to communicate errors in the response body.
* 201 (“Created”) MUST be used to indicate successful resource creation.
* 202 (“Accepted”) MUST be used to indicate successful start of an asynchronous action.
* 204 (“No Content”) SHOULD be used when the request is processed but the response body is intentionally empty.

### 4xx (Client Error Category)

* 400 (“Bad Request”) SHOULD be used to indicate a problem with the request and it is not processed.
* 401 (“Unauthorized”) MUST be used when there is a problem with the client’s credentials.
* 403 (“Forbidden”) SHOULD be used to forbid access regardless of authorization state.
* 404 (“Not Found”) MUST be used when a client’s URI cannot be mapped to a resource.
* 409 (“Conflict”) SHOULD be used to indicate a violation of resource state.

### 5xx (Server Error Category)

* 500 (“Internal Server Error”) SHOULD be used to indicate API malfunction.
* 503 (“Service Unavailable”) SHOULD be used to indicate that the server is down or unavailable to receive and process the request. Mostly if the server is undergoing maintenance or not initialized yet.

_NOTE: Not all codes are mentioned as many codes are mostly not applicable for typical API implementation or are implemented automatically by HTTP frameworks._

## Request/Response Body

Although REST is not limited to JSON, the JSON body representation SHOULD be used for both requests and responses.
For JSON bodies `camelCase` property names SHOULD be used.
Hypermedia SHOULD NOT be used.

## Request validation

Incoming requests SHOULD be validated against applicable constraints, including business rules.

API documentation SHOULD reflect enforced validation constraints, for example, required values, min and max lengths, ranges, accepted values, and formats.

Validation constraints that cannot be expressed as input constraints - for example, business rules involving multiple input fields - SHOULD be reported using a Problem Details response.

## Error response

When the server responds with an HTTP error response (4xx, 5xx), the error reason SHOULD be sent in a specified format. This allows the client to receive additional information that is not indicated by the HTTP status code. The format follows [RFC 9457 - Problem Details for HTTP APIs](https://tools.ietf.org/html/rfc9457). The Problem Details format is an IETF standard which is already [used by ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling-api).

**IMPORTANT:** Information put into error responses MUST always be carefully verified to exclude data leaks.

### Format

The error detail is returned as JSON.

| Key | Required | Description | Sample |
| --- | --- | --- | --- |
| title | yes | Short human readable title. | User not cool enough |
| status | no | MUST match the HTTP Status Code if provided. | 403 |
| type | no, but strongly recommended. | A string reference to identify the problem. It is considered a primary identifier. It is strongly recommended to be a URI to the problem description. | NotCoolEnough |
| detail | no | Longer human readable explanation. | Since the user is not a backend developer, it is not cool enough to access this endpoint. |
| instance | no | The `instance` member is a JSON string containing a URI reference that identifies the specific occurrence of the problem. | https://example.com/errors/12345 |
| `<extensions>` | no | Additional properties in the JSON that further describe the error. For example the keys in a form that were invalid. | See examples below |

```json
{
  "type": "{A string reference to identify the problem}",
  "title": "{Short human readable title}",
  "status": {HTTP status code},
  "detail": "{Longer human readable explanation}",
  "traceId": "{Unique identifier of the sequential trace}"
}
```

### Extensions

Extension properties can have any key and value format, however, there are certain standard extension keys for some scenarios.

| Key | Description | Format | Sample |
| --- | --- | --- | --- |
| traceId | Unique identifier of the sequential trace. | `"traceId": {w3c trace-id string}` | `"traceId": "00-967cff2fbeac4e2f701978b87fe3dedf-115c151ebebf6efc-00"` |
| invalidParams | Parameters in the request that were incorrect. | `"invalidParams": [{ "name": "PROPERTY_KEY", "reason": "ERROR_REASON" }]` | `"invalidParams": [{ "name": "email", "reason": "The email field is required." }]` |

```json
{
  "type": "{A string reference to identify the problem}",
  "title": "{Short human readable title}",
  "status": {HTTP status code},
  "detail": "{Longer human readable explanation}",
  "traceId": "{Unique identifier of the sequential trace}",
  "invalidParams": [
    {
      "name": "{Name of the parameter}",
      "reason": "{Reason why the parameter is invalid}"
    }
  ]
}
```

## Searching, sorting, filtering, grouping, pagination

### Query parameters

GET endpoints for resource collections and endpoints that return a list MAY provide searching, sorting and filtering capabilities.

Short and concise but still well-understandable query parameter names MUST be used.

#### Filtering

Filters SHOULD be introduced as field names in the query string. `camelCase` SHOULD be used for field names. If multiple filters are provided, they SHOULD work with `AND` logic:

> GET `/companies?category=banking&location=india`

Multiple filter values MAY be supported. If multiple filter values are provided, they SHOULD work with `OR` logic:

> GET `/companies?category=banking&location=india&location=china`

Common `s` query parameter MAY be introduced. The filter SHOULD be applied to more than one field in this case:

> GET `/companies?s=Acme`

Filters and search SHOULD work according to `starts with` and `case insensitive` logic by default. `contains` logic MAY be used but performance MUST be taken into account.

#### Sorting

Field to be sorted by SHOULD be introduced using `sortBy` query parameter. The value of the parameter SHOULD contain field name(s) to sort by:

> GET `/companies?sortBy=location`

Default sort SHOULD be used if omitted.

Default sort order SHOULD be by Id ascending.

Multiple values SHOULD be provided as a comma separated list. The first listed element has highest priority while the last one has the lowest:

> GET `/companies?sortBy=location,name`

`+` prefix SHOULD be used before value to explicitly indicate ascending sort order.

`-` prefix SHOULD be used before value to explicitly indicate descending sort order:

> GET `/companies?sortBy=+location,-name`

#### Grouping

Grouping on the backend side MAY be used.
Field to group by SHOULD be introduced using `groupBy` query parameter. The value of the parameter SHOULD contain field name(s) to group by:

> GET `/companies?groupBy=location`

Multiple `groupBy` values MAY be supported. Multiple values SHOULD be provided as a comma separated list. The first listed element has highest priority while the last one has the lowest:

> GET `/companies?groupBy=category,location`

Default behavior SHOULD be no grouping.

#### Pagination

GET endpoints for resource collections and endpoints that return a list with more than 20 elements SHOULD use pagination.
Pagination MUST be used only together with explicit sorting.

`take` SHOULD be used as the query parameter name for specifying page size.

`take` query parameter MUST have default value. 20 is RECOMMENDED as default value.

`take` query parameter MUST have maximum value. 1000 is RECOMMENDED as maximum value.

##### Skip+Take

SHOULD be mostly used for non-public APIs when a grid and strict pagination are required.
SHOULD BE AVOIDED for PUBLIC APIs.

`skip` SHOULD be used as query parameter name for specifying count of items to skip before taking next items.

##### Take+Continuation token

SHOULD BE PREFERRED.

SHOULD be used when it is required to continue from the exact same place regardless of items potentially added or removed between calls.

SHOULD be used from a performance optimization point of view.

`ct` SHOULD be used as query parameter name.

The continuation token MAY be a string representation of the last item id.

##### Response contracts

Collection or resource representation SHOULD be used directly without additional wrappers.

Headers SHOULD be used to provide metadata.

Example for a collection:

```json
[
    { "id": 1, "name": "Item A" },
    { "id": 2, "name": "Item B" }
]
```

Example for a resource:

```json
{
  "id": 1,
  "name": "Item A"
}
```

`X-Total-Count` header SHOULD be used to indicate total count of elements available for querying.

`X-Total-Count` SHOULD be included ONLY if it is easy, possible and convenient to calculate it and there is no significant performance hit from calculating it. Significant performance hit MAY be defined as calculating `total count` taking more than 10% of the response time.

`Continuation-Token` header SHOULD be used to provide continuation token.

### Complex cases

**Internal endpoints for complex grid/table search**

In case of complex and/or not fitting into the query string filtering and sorting conditions, a `/search` action MAY be introduced.
POST `/search` endpoint MUST be used in this case:

> POST `/companies/search`

When consumed by Kendo Grid (or similar data-grid components adopting this schema), POST `/search` MUST receive a JSON object payload compatible with the Kendo Grid request contract.

The request contract MUST use the following top-level properties:

| Property | Required | Description |
| --- | --- | --- |
| `skip` | no | Number of items to skip. Defaults to `0`. |
| `take` | yes | Number of items to return. MUST be greater than `0`. |
| `sort` | no | Array of sort descriptors. If omitted, backend default sort MAY be applied. |
| `filter` | no | Either a simple filter descriptor or a recursive composite filter descriptor. |

The sort descriptor contract MUST use the following properties:

| Property | Required | Description | Sample |
| --- | --- | --- | --- |
| `field` | yes | Target field name. | `"name"` |
| `dir` | yes | Sort direction. Supported values are `asc` and `desc`. | `"asc"` |

The simple filter descriptor contract MUST use the following properties:

| Property | Required | Description | Sample |
| --- | --- | --- | --- |
| `field` | yes | Target field name. | `"status"` |
| `operator` | yes | Filter operator. Supported values are `eq`, `neq`, `lt`, `lte`, `gt`, `gte`, `contains`, `doesnotcontain`, `startswith`, `endswith`, `isnull`, `isnotnull`, `isempty`, `isnotempty`. | `"eq"` |
| `value` | no | Filter value. Backend accepts JSON string, number, boolean, or `null` and normalizes it to string or `null`. | `"Active"` |
| `ignoreCase` | no | Case-insensitive comparison flag where applicable. | `true` |

The composite filter descriptor contract MUST use the following properties:

| Property | Required | Description | Sample |
| --- | --- | --- | --- |
| `logic` | yes | Logical operator used to combine nested filters. Supported values are `and` and `or`. | `"and"` |
| `filters` | yes | Array of simple or composite filter descriptors. | `[{ "field": "status", "operator": "eq", "value": "Active" }]` |

Request example:

```json
{
  "skip": 100,
  "take": 50,
  "sort": [
    { "field": "createdAt", "dir": "desc" },
    { "field": "name", "dir": "asc" }
  ],
  "filter": {
    "logic": "and",
    "filters": [
      {
        "field": "status",
        "operator": "eq",
        "value": "Active"
      },
      {
        "logic": "or",
        "filters": [
          {
            "field": "priority",
            "operator": "gte",
            "value": 3
          },
          {
            "field": "name",
            "operator": "contains",
            "value": "Acme",
            "ignoreCase": true
          }
        ]
      }
    ]
  }
}
```

Response contract for Kendo Grid endpoints SHOULD use the following JSON object shape:

| Property | Required | Description |
| --- | --- | --- |
| `data` | yes | Array of result items for the current page. |
| `total` | yes | Total number of items matching the request. |

Response example:

```json
{
  "data": [
    { "id": 1, "name": "Item A" },
    { "id": 2, "name": "Item B" }
  ],
  "total": 248
}
```

## Versioning

All consumers and clients SHOULD migrate to and use the latest version of APIs as soon as possible.

New version MUST be introduced if incoming and/or outgoing contracts are changed and changes are breaking. Breaking changes include the following, as they usually prevent using an endpoint without changes on the client side:

* When a field has been removed, renamed or field type is changed
* When a request field has been made required
* When a new required query parameter has been added
* etc.

New version MAY be introduced if the contracts are not changed but the underlying implementation has changed significantly and differentiation between behaviors is required.

Non-breaking changes like adding new non-required fields SHOULD NOT introduce a new version.

`v<number>` route segment after `/api` segment SHOULD be used for API versioning. The first version of an endpoint SHOULD omit the version segment, although it SHOULD be considered as `v1` endpoint and the next endpoint version should have `v2` segment.

### Examples

> ✅GOOD:  
> GET `https://example.com/api/users`  
> GET `https://example.com/internal/api/users`  
> GET `https://example.com/in-cluster/api/users`  
> GET `https://example.com/api/v2/users`  
> GET `https://example.com/internal/api/v2/users`  
> GET `https://example.com/in-cluster/api/v2/users`  
> ❌BAD:  
> GET `https://example.com/v2/api/users`  
> PUT `https://example.com/api/users/v2/{userId}/password/reset`  

### Version change visualization

![Version change visualization](./date-vs-number-versioning.svg)  
[Source excalidraw file](./date-vs-number-versioning.excalidraw)

## Authentication and authorization

By default, JWTs issued by the configured identity provider SHOULD be used for authentication.
API keys for internal and in-cluster endpoints SHOULD be avoided and treated as legacy where token-based authentication is available.

## Caching

API Caching relates to usage of ETag, If-None-Match, Last-Modified, If-Modified-Since validation headers, also called Conditionals. Usually used together with 304 (“Not Modified”) response and allows saving bandwidth by omitting the response body.

Caching MAY be used if required.

## Rate Limiting

Each API SHOULD be rate limited.

# API Deprecation

Deprecated APIs SHOULD return `Deprecation: @<unix_timestamp>` header [RFC9745](https://datatracker.ietf.org/doc/html/rfc9745).

`Sunset: <IMF-fixdate>` header SHOULD be used to return a human-readable timestamp representation.

Both timestamps MUST point to the same point in time.

The clients MUST expect that the API is not accessible after the timestamp.

**Example**

> Deprecation: @1719791999  
> Sunset: Sun, 30 Jun 2024 23:59:59 GMT  

Deprecation timestamp MUST be in the future.

Deprecation timestamp SHOULD give reasonable time to migrate. 2 years is RECOMMENDED.

API Clients MUST be notified about deprecations explicitly through available communication channels.

`Deprecation-Reason` header MAY be used to provide a human-readable deprecation reason. The text MUST include the deprecation timestamp in a human-readable format and MAY contain mitigation information or a link to such information.

> `Deprecation-Reason: The endpoint is deprecated and will be removed on 2025-12-31. See: https://example.com/migration`

`Link` header MAY be used to provide additional information about a successor of the method if it is not obvious.

> `Link: <https://example.com/api/v2/users>; rel="successor-version"`
