# Deciding what belongs on screen

This guide is part of the [design-first workflow](UI-DESIGN-SYSTEM.md#mandatory-4-step-design-first-ui-workflow). It applies to desktop windows, menus, keyboard commands, web views, loading states and error messages. Use one review for the task across its entry points. The review belongs in the existing issue, proposal or pull request.

## 1. Describe the work before the interface

Complete one sentence in terms a researcher would use. “While comparing two papers I need to return to the passage I was reading so that I can check the claim.” Include the current project, the object being acted on, the result and the cost of a mistake. Identify the current route and the evidence that it fails. A reported problem, a reproduced failure, a platform convention and an assumption carry different weight.

Inspect the same action in the library, project, reader, search results, menus and keyboard paths that actually expose it. Decide which shared component or service owns it. Keep familiar names and outcomes. Move an action to the object it affects when doing so shortens the task without obscuring scope.

This follows the [Government Design Principles](https://www.gov.uk/guidance/government-design-principles) on identifying needs, simplifying work and iterating from evidence, and Nielsen Norman Group's [usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) on system status, consistency, recognition and recovery.

## 2. Compare the alternatives

For every proposed or existing element touched by the change, imagine the same task with the element visible, available on demand, and absent. Include the unchanged interface as a baseline. Group repeated controls that have the same purpose and consequences.

| Choice | What must justify it | What would make the choice fail |
| --- | --- | --- |
| Keep visible or add | The next action is common or hard to discover, information affects a decision now, or a mistake would be costly. Identify what will have less space. | A second title, a persistent success message or another button repeats a result already apparent in the content. |
| Merge or move | Two routes do the same job. A shared destination retains the object, scope and result. | Searching from a project unexpectedly searches a different conversation scope, or the move drops a keyboard path. |
| Collapse or show on demand | The detail is needed occasionally. The remaining cue predicts what will open and shows any constraint still in force. | Users must remember a hidden filter, cannot find the next step, lose their place, or cannot see how to reopen the pane. |
| Remove a visual element | No necessary action, decision, warning or recovery path depends on it. Name the remaining route where a capability is retained. | A user can no longer perform the task, verify its target or recover from failure. Removing a capability, check or stored data needs its own explicit scope. |

If an infrequent action can cause loss, keep its consequences apparent **at the decision point**. A permanent warning or a confirmation for every harmless click would make the important warning easier to miss. A compact interface can contain more useful information than a sparse one. Compare task success, mistakes, detours and loss of context instead of using the number of buttons as a score.

See [Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/) and [GOV.UK Details](https://design-system.service.gov.uk/components/details/) for the distinction between occasional help and information most people need. Use [Apple Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars) for frequently used actions and [Apple Context menus](https://developer.apple.com/design/human-interface-guidelines/context-menus) and [Windows menus](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/menus-and-context-menus) for selection-specific commands. A context menu is easy to overlook. Use an existing menu or command search where discovery matters and support the platform keyboard equivalent. Avoid creating a row of duplicate buttons.

## 3. Protect the interaction

- **Scope and state.** Show enough to identify the active document, selection, filter, project and destination when they affect the result. For multiple selection show how many items will change. Right-clicking a selected item acts on the selection. Right-clicking another item retargets the menu to that item.
- **Focus and access.** Use a native button or link for its intended action. Give icons accessible names and recognizable cues. Keyboard users must be able to reach, operate and leave the control. When hiding the focused region, place focus on the trigger or a logical neighbor. Expose expanded and selected state. Keep the focused item visible and provide alternatives to precision dragging. Use labels or shapes in addition to color.
- **Continuity.** Collapsing, resizing and returning preserve input, filters, selection and reading position in the same scope. A new workspace, document or project must not inherit a draft, action target or attachment that belongs elsewhere. A deep link or an explicit jump can supersede restoration once.
- **Feedback and recovery.** Let the changed content confirm routine success. Show meaningful delays, failures and unsaved changes close to the affected item. A failed load is different from an empty result. Explain what is safe to retry. Retain work when a request fails. Make consequential changes reversible or show the target and consequences for review before applying them. Distinguish removing an association, moving to trash and permanent deletion.
- **Responsive behavior.** Reduce secondary detail before taking space from the research material. Check long titles, translations, larger text, empty lists, many tabs and disabled permissions. Opening a panel must leave an operable way to close it. Avoid controls that move under the pointer as state changes.

Use W3C's [disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/), [menu button](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/), [tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/) and [grid](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) patterns when those interaction models apply. The WCAG 2.2 explanations of [keyboard operation](https://www.w3.org/WAI/WCAG22/Understanding/keyboard.html), [visible focus](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html), [drag alternatives](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html), [status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) and [error prevention](https://www.w3.org/WAI/WCAG22/Understanding/error-prevention-legal-financial-data.html) supply testable checks. The project examples below are local design decisions.

## 4. Test the cost of the decision

Before implementation, demonstrate the ordinary path and the highest-risk alternative in the interactive preview. After implementation, start from the normal entry point with isolated fixtures. Try the task without a tooltip, insider instructions or a memorized shortcut. Repeat with the keyboard, the pane closed, a compact window and an interrupted operation. Follow the [native and visual checks](UI-DESIGN-SYSTEM.md#mandatory-4-step-design-first-ui-workflow) for both sizes, themes, locales and accents.

| Example task | Decision | Try to disprove it |
| --- | --- | --- |
| Open a project and finish one task | Open by card click. Put item commands in the context menu. | Click the checkbox and press Space on it. Does the project also open? Can the focused card open its menu by keyboard and cancel without a change? |
| Find a paper with the rail collapsed | Share filters across rail states. Preserve an active cue and a way to clear it. | Hide the rail with zero matches. Can someone tell why the list is empty and restore all results? |
| Read, mark text and switch papers | Put fit width in the zoom menu. A single click selects the mark in place. Double-click reveals it in the inspector. Hide routine integrity success. | Change zoom, close the active tab while loading, then reopen it. Check page, offset and highlight alignment. Simulate an integrity or save failure. |
| Cite the published version | Place source, format and editable key together at the point of copying. Put defaults in Settings. | Remove the publication date or fail a lookup. Is a local edit time ever presented as a source date? Can a custom key be lost? |
| Send selected material to a model | Show the chosen model and attachments. Reveal routes and project contents on demand. | Select a duplicate model name, change project or cancel preparation. Verify the exact route, included material and whether a send occurred. |

Have a reviewer attempt the failure the design is most likely to hide. Fix and replay the failing step and the adjacent successful path. Summarize the **task, evidence, choice, cost, remaining route, observed result and limit** in the existing review. A screenshot can show layout. Interaction and persistence need a replay or a test. An agent walkthrough is not a study with participants. For user research, follow the [GOV.UK usability testing guide](https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing) and give participants a realistic goal without revealing the steps.
