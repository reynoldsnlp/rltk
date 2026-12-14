/**
 * Background Service Worker for RLTK Extension
 *
 * This file acts as the central hub for the extension, handling:
 * 1. Extension lifecycle events (installation).
 * 2. Side panel interactions (opening the panel).
 * 3. Content script injection (managing activeTab permissions).
 * 4. Message routing between the side panel, content scripts, and offscreen document.
 * 5. Offscreen document management for WASM processing.
 */

const annotatedTabs = new Set();
const activeSidePanelPorts = new Set();

const CONTENT_SCRIPT_FILES = [
    'rltk/utils/misc.js',
    'rltk/utils/tokenSelector.js',
    'rltk/activities.js',
    'rltk/topics/adjectives.js',
    'rltk/topics/aspects.js',
    'rltk/topics/reading-tutor.js',
    'rltk/topics/gerunds.js',
    'rltk/topics/nouns.js',
    'rltk/topics/participles.js',
    'rltk/topics/phonetics.js',
    'rltk/topics/prepositions.js',
    'rltk/topics/roots.js',
    'rltk/topics/stress.js',
    'rltk/topics/verbs.js',
    'rltk/content.js'
];

// Side panel requests that are forwarded to the tab's content script
const CONTENT_SCRIPT_ACTIONS = new Set([
    'enhance', 'abort', 'restore', 'get_status',
    'get_reading_tutor_status', 'get_reading_tutor_restore_hash', 'get_text_hash'
]);

function isAccessErrorMessage(message) {
    if (!message) return false;
    return message.includes('Cannot access this page') ||
        message.includes('Cannot access a chrome:// URL') ||
        message.includes('The extensions gallery cannot be scripted') ||
        message.includes('Extension manifest must request permission') ||
        message.includes('Cannot access contents of the page') ||
        message.includes('Cannot run on this system page');
}

/**
 * Creates the offscreen document if it doesn't exist.
 * The offscreen document is used for heavy WASM processing (HFST/CG3).
 */
async function createOffscreenDocument() {
  // Check if an offscreen document already exists
  try {
      const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT']
      });

      if (existingContexts.length === 0) {
        await chrome.offscreen.createDocument({
          url: 'rltk/offscreen.html',
          reasons: ['DOM_SCRAPING'],
          justification: 'HFST WASM processing requires relaxed CSP'
        });
      }
  } catch (error) {
      if (!error.message.includes('Only a single offscreen document may be created')) {
          throw error;
      }
  }

  // Wait for the offscreen document to be ready
  let retries = 50; // 5 seconds
  while (retries > 0) {
      try {
          const response = await chrome.runtime.sendMessage({
              target: 'offscreen',
              action: 'ping'
          });
          if (response && response.success) return;
      } catch (e) {
          // Ignore
      }
      await new Promise(resolve => setTimeout(resolve, 100));
      retries--;
  }
  console.warn('Offscreen document did not respond to ping.');
}

// Set up side panel on installation
chrome.runtime.onInstalled.addListener(() => {
  // We handle the click manually to ensure script injection happens while activeTab is fresh
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false })
    .catch((error) => console.error(error));
});

// Handle action click to open side panel and inject scripts
chrome.action.onClicked.addListener(async (tab) => {
  // 1. Open the side panel immediately to provide feedback
  try {
    // Open in the current window
    await chrome.sidePanel.open({ tabId: tab.id, windowId: tab.windowId });
  } catch (error) {
    console.error('Background: Failed to open side panel:', error);
  }

  // 2. Attempt to inject scripts using the activeTab permission from the click
  try {
    await ensureContentScriptLoaded(tab.id);
    // Notify side panel that access has been granted
    chrome.runtime.sendMessage({ action: 'access_granted', tabId: tab.id })
        .catch(() => {}); // Ignore error if side panel is not open/listening
  } catch (error) {
        if (!isAccessErrorMessage(error?.message || String(error))) {
            console.warn('Background: Script injection on click failed (non-fatal):', error);
        }
  }
});

// In-flight injections by tab id, so simultaneous requests inject only once
const pendingInjections = new Map();

/**
 * Helper function to inject content scripts into a tab.
 * This is necessary because we don't use automatic content script injection
 * to avoid requesting broad host permissions.
 */
function ensureContentScriptLoaded(tabId) {
    if (!pendingInjections.has(tabId)) {
        pendingInjections.set(tabId, injectContentScript(tabId)
            .finally(() => pendingInjections.delete(tabId)));
    }
    return pendingInjections.get(tabId);
}

async function injectContentScript(tabId) {
    try {
        await chrome.tabs.sendMessage(tabId, { action: 'ping' });
    } catch (error) {
        try {
            await chrome.scripting.insertCSS({
                target: { tabId: tabId },
                files: ['rltk/content.css'],
            });
            await chrome.scripting.executeScript({
                target: { tabId: tabId },
                files: CONTENT_SCRIPT_FILES,
            });
        } catch (injectionError) {
            const message = `Cannot access this page. Script injection failed: ${injectionError.message}`;
            if (!isAccessErrorMessage(message)) {
                console.warn(message);
            }
            throw new Error(message);
        }
    }
}

// Message listener for communication between components
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Already addressed to the offscreen document, which answers directly
    if (request.target === 'offscreen') return;

    // Forward analysis/generation/model requests to the offscreen document
    if (['morph_analysis', 'generate', 'get_model_data', 'analyze_l2'].includes(request.action)) {
        (async () => {
            try {
                await createOffscreenDocument();
                const response = await chrome.runtime.sendMessage({
                    ...request,
                    target: 'offscreen',
                    sourceUrl: request.sourceUrl || sender?.tab?.url || 'unknown'
                });
                sendResponse(response);
            } catch (error) {
                console.error('BACKGROUND: Error:', error.message);
                sendResponse({ success: false, error: error.message });
            }
        })();
        return true; // Keep the message channel open for async response
    }

    // Handle side panel requests to communicate with content script
    if (CONTENT_SCRIPT_ACTIONS.has(request.action)) {
        (async () => {
            try {
                let tabId;
                if (request.tabId) {
                    tabId = request.tabId;
                } else {
                    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                    if (tabs.length === 0) {
                        throw new Error('No active tab found');
                    }
                    tabId = tabs[0].id;
                }

                // Track annotated tabs
                if (request.action === 'enhance') {
                    annotatedTabs.add(tabId);
                } else if (request.action === 'restore') {
                    annotatedTabs.delete(tabId);
                }

                // Ensure content script is loaded
                await ensureContentScriptLoaded(tabId);

                // Forward the message to content script
                const response = await chrome.tabs.sendMessage(tabId, request);

                // Propagate error responses from content script
                if (response && response.success === false) {
                    sendResponse({ success: false, error: response.error || 'Content script operation failed' });
                } else {
                    sendResponse({ success: true, data: response });
                }
            } catch (error) {
                if (!isAccessErrorMessage(error?.message || String(error))) {
                    console.error('BACKGROUND: Error forwarding message:', error.message);
                }
                sendResponse({ success: false, error: error.message });
            }
        })();
        return true; // Keep the message channel open for async response
    }

    // Handle request to inject content script (e.g. from side panel)
    if (request.action === 'inject_content_script') {
        (async () => {
            try {
                let targetTabId = request.tabId;
                if (!targetTabId) {
                    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                    if (tabs.length > 0) {
                        targetTabId = tabs[0].id;
                    }
                }

                if (targetTabId !== undefined) {
                    await ensureContentScriptLoaded(targetTabId);
                    sendResponse({ success: true, tabId: targetTabId });
                } else {
                    sendResponse({ success: false, error: "No tab specified or active" });
                }
            } catch (error) {
                // Silently fail for expected permission issues
                if (!isAccessErrorMessage(error.message)) {
                    console.error('Auto-injection failed:', error);
                }
                sendResponse({ success: false, error: error.message });
            }
        })();
        return true;
    }
});

// Listen for connections from the side panel to track its lifecycle
chrome.runtime.onConnect.addListener((port) => {
    if (port.name.startsWith('sidepanel')) {
        activeSidePanelPorts.add(port);

        port.onDisconnect.addListener(() => {
            activeSidePanelPorts.delete(port);

            // If no more side panels are open, clean up all annotated tabs
            if (activeSidePanelPorts.size === 0) {
                (async () => {
                    let storedTabIds = [];
                    try {
                        const allState = await chrome.storage.session.get(null);
                        storedTabIds = Object.keys(allState)
                            .filter((key) => key.startsWith('tabState_'))
                            .map((key) => Number(key.slice('tabState_'.length)))
                            .filter((value) => Number.isFinite(value));
                    } catch (error) {
                        // Ignore storage errors
                    }

                    const restoreTargets = new Set([...annotatedTabs, ...storedTabIds]);

                    for (const tabId of restoreTargets) {
                        chrome.tabs.sendMessage(tabId, { action: 'restore' })
                            .catch(() => {
                                // Tab might be closed or not accessible
                                annotatedTabs.delete(tabId);
                            });
                    }
                    annotatedTabs.clear();
                })();
            }
        });
    }
});

// Clean up tracked tabs when they are closed
chrome.tabs.onRemoved.addListener((tabId) => {
    annotatedTabs.delete(tabId);
});
