/**
 * Shared JSDoc type definitions for Sci-Station's zero-build native ES modules
 * (ADR-0006). Pure comment-based contracts consumed by opt-in `tsc --noEmit`
 * checks with zero runtime overhead.
 */

/**
 * @typedef {object} ProjectSummary
 * @property {string} id
 * @property {string} name
 * @property {string} [path]
 * @property {string} [status]
 * @property {boolean} [archived]
 * @property {number} [revision]
 */

/**
 * @typedef {object} PaperSummary
 * @property {string} id
 * @property {string} title
 * @property {string[]} [authors]
 * @property {string} [arxiv]
 * @property {string} [doi]
 * @property {string} [file_sha256]
 * @property {number} [page_count]
 * @property {number} [revision]
 * @property {string[]} [projects]
 */

/**
 * @typedef {object} ReaderSelection
 * @property {number} page
 * @property {string} quote
 * @property {string} [digest]
 * @property {number} [start]
 * @property {number} [end]
 * @property {Array<Record<string, number>>} [boxes]
 */

/**
 * @typedef {object} ReaderPosition
 * @property {number} page
 * @property {number} [zoom]
 * @property {number} [scrollRatio]
 * @property {string} [tab]
 */

/**
 * @typedef {object} MeetingMember
 * @property {string} id
 * @property {string} [name]
 * @property {string} [role]
 * @property {string} [model]
 * @property {string} [provider]
 * @property {string} [effort]
 */

/**
 * @typedef {object} MeetingTurn
 * @property {string} [id]
 * @property {string} [member_id]
 * @property {string} [speaker]
 * @property {string} [role]
 * @property {string} [status]
 * @property {string} [text]
 * @property {string} [error]
 * @property {string} [started_at]
 * @property {string} [finished_at]
 */

/**
 * @typedef {object} MeetingRound
 * @property {number} number
 * @property {string} [prompt]
 * @property {string} [status]
 * @property {string} [preset]
 * @property {string} [phase]
 * @property {MeetingTurn[]} [turns]
 */

/**
 * @typedef {object} MeetingSession
 * @property {string} id
 * @property {string} [title]
 * @property {string} [status]
 * @property {string} [project_id]
 * @property {string} [project_path]
 * @property {MeetingMember[]} [members]
 * @property {MeetingRound[]} [rounds]
 * @property {number} [revision]
 */

/**
 * @typedef {object} LabRunSummary
 * @property {string} id
 * @property {string} [title]
 * @property {string} [status]
 * @property {string} [project_id]
 * @property {string} [model]
 * @property {string} [updated_at]
 */

/**
 * @typedef {object} ResearchEngine
 * @property {Record<string, any>} state
 * @property {() => void} start
 * @property {(url: string, opts?: RequestInit) => Promise<any>} request
 * @property {(path: string, push?: boolean) => Promise<void>} go
 * @property {() => Promise<void>} refresh
 * @property {(id?: string) => void} [openWikiNote]
 * @property {(id?: string) => void} [openMaterialEvidence]
 * @property {(kind: string, payload?: any) => void} [formAction]
 * @property {(kind: string, payload?: any) => void} [libraryForm]
 * @property {(action: string, payload?: any) => void} [linkedMaterialsAction]
 * @property {Record<string, any>} [library]
 */

/**
 * @typedef {object} StudioState
 * @property {Record<string, any> | null} settings
 * @property {MeetingSession[]} sessions
 * @property {string | null} selected
 * @property {MeetingSession | null} session
 * @property {string | null} activeProject
 * @property {boolean} rebinding
 * @property {string} projectListStatus
 * @property {boolean} draftOpen
 * @property {string} view
 * @property {boolean} writing
 * @property {boolean} filePanelOpen
 */

export const JSDOC_TYPES_VERSION = 1;
