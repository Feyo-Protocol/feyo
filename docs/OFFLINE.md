# Offline support (proposed)
The worker caches only the dedicated offline document, its stylesheet and two brand icons. All navigations try the network first; no normal HTML, API, ledger data or payment request is stored. Non-GET and cross-origin requests are never intercepted. No background sync or transaction queue exists.
An installed update waits until all old controlled tabs close; finish payment reviews and signing before closing them. No forced activation or reload is used. To remove offline support, unregister the worker and clear the Feyo offline cache in browser site settings.
Installability, update UX and browser regression validation remain pending.

The Update safely button explains the activation procedure. It deliberately never forces a reload or interrupts another payment tab.
