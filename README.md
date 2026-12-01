# glug-web

`/c/*` (a collection link) is left out of `.well-known/apple-app-site-association` on purpose: TestFlight builds 34 to 37 would open the app for it and drop the link. Adit adds `{ "/": "/c/*", "comment": "A collection." }` after `/s/*` once build 38 is on TestFlight.
