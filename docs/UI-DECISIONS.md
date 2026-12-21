# Deciding what belongs on screen

This guide is part of the [design-first workflow](UI-DESIGN-SYSTEM.md#mandatory-4-step-design-first-ui-workflow). It applies to desktop windows, menus, keyboard commands, web views, loading states and error messages. Use one review for the task across its entry points. The review belongs in the existing issue, proposal or pull request.

## Start with the result

Someone who wants to keep a passage for Friday's meeting should be able to read it, save it privately, choose what to share, and return to the exact passage later. They need to know which people can see the result. They can do all this without learning how parsing, storage, search, synchronization or permissions are implemented.

For a new workflow or a change to an existing one, work down this table in order. Use the answers in the existing design review. Check the experience in reverse, starting at each control and tracing it back to a user outcome. Apply this to individual researchers and research groups, including work before selecting a project.

| Decision | Question | Evidence to put in the review |
| --- | --- | --- |
| 1. Goal | Who needs what result, and what would a mistake cost? | A task someone can attempt without being told which controls to use. |
| 2. Journey | How do they start, pause, resume, finish and later verify it? | Ordinary entry, existing route, interruption, return point and end state. |
| 3. Concepts | What must they recognize or decide? | Space and audience, content, association and action. Use names from their work. |
| 4. Location | Where would someone look first? | The object's existing home and the shortest discoverable route. |
| 5. Interaction | Can they predict the scope and outcome before acting? | Trigger, observable result, keyboard equivalent, cancellation, failure and recovery. |
| 6. Presentation | What matters at this moment? | Keep the work prominent, then scope, next action and supporting detail. Compare compact and standard windows. |
| 7. Implementation | Which capabilities are already available? | Reuse the domain operation, identity, permission check and UI Kit. Identify the smallest missing capability last. |

Resolve trade-offs in this order. Protect data and user control first, then successful completion and consistent meanings, then speed and visual simplicity. A shorter toolbar fails if it hides the audience of a share or leaves someone guessing why a list is empty.

### One task across many surfaces

| User need | First place to look | Keep consistent elsewhere |
| --- | --- | --- |
| Return to an independent activity | Navigation | A destination earns space through repeated work. Installing a provider adds no destination. |
| Change the view of the same content | Tabs or local view switch | Keep the underlying identity, selection and filters. |
| Act on a selection | Nearby toolbar, with secondary actions in its context menu | The palette, menu, shortcut and toolbar dispatch the same operation against the same current selection. |
| Get help while reading | Inspector or contextual Ask | Keep the document in place. Return focus to the opener on close. |
| Change a long-lived default | Settings | An additional translator adds a provider choice behind one Translate action. |
| Recover | Where the problem interrupted the task | Keep the draft and name a safe remedy. A failed read must not look like an empty list. |

Use one term per consequence. **Close** ends a view. **Hide** changes placement. **Disable** stops availability in the chosen scope. **Revoke** withdraws authority through every route. **Remove from project** changes an association. **Uninstall** removes code. **Delete** names the data at risk. Do not promote any of these to a stronger operation on retry.

For [PLAT-001](BACKLOG.md#plat-001--research-workbench), use the existing 0.2.0 research workbench as the default. A student doing research can move between reading, tasks and group work without choosing a different identity, mode or package set. Keep the current visual style and familiar locations. Preserve the existing workspace, project, current object and unfinished work. Discuss any additional feature or visual change with the maintainer before including it in a proposal or implementation.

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

For the [workbench proposal](rfcs/RFC-0008-task-first-workbenches.md), ask five first-time research participants to find a paper, keep a private annotation, check a related task and return to the source. Evaluate the agreed team behavior separately using authorized test data. Record first incorrect choices, help, time to first result, recovery and any unintended audience or edit. The proposed threshold is at least four unaided completions per task and zero unintended disclosure, deletion or cross-space edits. Do not count fixture runs as participants.
