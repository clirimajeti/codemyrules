# 3. Layer order

Status: accepted

## Decision

The service has three layers: web, infrastructure and application.
The dependencies point to the application layer.
Web imports application only; it reaches infrastructure through application.
Infrastructure may import application, because it implements the ports that application defines.
Application holds the use cases and the ports, and it must not import infrastructure or web.

## Consequences

Use cases are testable without a database.
Adapters in infrastructure are replaceable.
