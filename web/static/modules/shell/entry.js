import { initializeAppearance } from "../shared/appearance.js";
import { loadAsset } from "../shared/assets.js";
import { initializeLanguage } from "../shared/interface-language.js";
import { initializeIcons } from "../shared/ui-icons.js";
import { initializeContextRail } from "./context-rail.js";
import { initializeProjectEditor } from "./project-editor.js";
import { initializeProjectSidebar } from "./project-sidebar.js";
import { initializeShellLayout } from "./shell-navigation.js";
import { initializeWorkspaceNav } from "./workspace-nav.js";
import { initializeWorkspaceSetup } from "./workspace-setup.js";

initializeWorkspaceSetup(() => loadAsset("/static/workspace-setup.css"));
initializeAppearance();
initializeLanguage();
initializeIcons();

const layout = initializeShellLayout();
const editor = initializeProjectEditor();
const sidebar = initializeProjectSidebar(editor.open);
// Archive transcripts share the shell, but omit its interactive rail controls.
const rail = document.getElementById("shell-assist") ? initializeContextRail() : null;
initializeWorkspaceNav({layout, sidebar, rail});
