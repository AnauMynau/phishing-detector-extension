// Hosts the optional on-device explanation model (WebLLM) so it stays loaded between popup
// openings while the service worker is alive. It never receives page content: the popup sends
// only the structured findings already shown to the user. Nothing here scans pages.
import {ExtensionServiceWorkerMLCEngineHandler} from './vendor/web-llm/index.js';

let handler;
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'web_llm_service_worker') return;
  if (handler === undefined) handler = new ExtensionServiceWorkerMLCEngineHandler(port);
  else handler.setPort(port);
  port.onMessage.addListener(handler.onmessage.bind(handler));
});
