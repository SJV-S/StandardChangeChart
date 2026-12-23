
export const EVENTS = {
    // Data Events
    DATA_ENTRY_SUBMITTED: 'data:entry_submitted',
    DATA_ENTRY_UPDATED: 'data:entry_updated',
    DATA_ENTRY_DELETED: 'data:entry_deleted',
    DATA_START_DATE_CHANGED: 'data:start_date_changed',
    DATA_BIN_DAY_CHANGED: 'data:bin_day_changed',
    DATA_CHART_REFRESH: 'data:chart_refresh',
    CHART_RENDERED: 'chart:rendered',

    SILO_ALLOCATION_CHANGED: 'silo:allocation_changed',
    SILO_ACTIVE_CHANGED: 'silo:active_changed',
    SILO_ADOPTED: 'silo:adopted',
    // A silo's display name. Persisted like any other chart content, but
    // purely cosmetic — nothing resolves a silo by it.
    SILO_LABEL_CHANGED: 'silo:label_changed',
    SILO_LABEL_LAYOUT_CHANGED: 'silo:label_layout_changed',
    SILO_LABEL_HIGHLIGHT: 'silo:label_highlight',
    SILO_MODE_CHANGED: 'silo:mode_changed',

    // Line Events
    LINE_VISIBILITY_CHANGED: 'line:visibility_changed',

    LINE_PHASE_SAVED: 'line:phase_saved',
    LINE_PHASE_STYLE_CHANGED: 'line:phase_style_changed',
    LINE_AIM_SAVED: 'line:aim_saved',
    LINE_AIM_STYLE_CHANGED: 'line:aim_style_changed',
    LINE_CEL_SAVED: 'line:cel_saved',
    LINE_CEL_STYLE_CHANGED: 'line:cel_style_changed',
    LINE_CEL_EDIT_REQUESTED: 'line:cel_edit_requested',
    LINE_CEL_SETTINGS_CHANGED: 'line:cel_settings_changed',
    LINE_EDITED: 'line:edited',
    LINE_REMOVED: 'line:removed',
    NOTE_SAVED: 'note:saved',

    // Drawing Mode Events
    MODE_PHASE_ACTIVATE: 'mode:phase_activate',
    MODE_AIM_ACTIVATE: 'mode:aim_activate',
    MODE_CEL_ACTIVATE: 'mode:cel_activate',
    MODE_ALL_DEACTIVATE: 'mode:all_deactivate',

    // Navigation Events
    NAV_TAB_SWITCH: 'nav:tab_switch',
    NAV_TAB_REQUESTED: 'nav:tab_requested',
    NAV_DATA_SUBTAB_SWITCH: 'nav:data_subtab_switch',

    // UI Events
    UI_LEGEND_RENDER: 'ui:legend_render',
    UI_LEGEND_VISIBILITY_CHANGED: 'ui:legend_visibility_changed',
    UI_TRACE_STYLE_CHANGED: 'ui:trace_style_changed',
    UI_SERIES_EDIT_REQUESTED: 'ui:series_edit_requested',
    UI_ENTRY_EDIT_REQUESTED: 'ui:entry_edit_requested',

    // Flash Events (brief highlight-then-restore, purely cosmetic — not in
    // EVENT_CATEGORY_MAP since these never mutate chartState)
    UI_LINE_FLASH_REQUESTED: 'ui:line_flash_requested',
    UI_SERIES_FLASH_REQUESTED: 'ui:series_flash_requested',

    COUNT_SERIES_ADDED: 'count:series_added',
    COUNT_SERIES_REMOVING: 'count:series_removing',
    COUNT_SERIES_REMOVED: 'count:series_removed',

    // Fan Events
    FAN_VISIBILITY_CHANGED: 'fan:visibility_changed',
    FAN_POSITION_CHANGED: 'fan:position_changed',

    SERIES_VISIBILITY_CHANGED: 'series:visibility_changed',

    ACTIVE_CHART_CHANGED: 'chart:active_changed',

    // Chart Settings Events
    CHART_NAME_CHANGED: 'chart:name_changed',
    CHART_FIELDS_REPLACED: 'chart:fields_replaced',
    CHART_WINDOW_CHANGED: 'chart:window_changed',
    Y_DECADES_CHANGED: 'chart:y_decades_changed',
    CELERATION_ZOOM_CHANGED: 'chart:celeration_zoom_changed',
    CHART_HEIGHT_CHANGED: 'chart:height_changed',
    CHART_TYPE_CHANGED: 'chart:type_changed',
    CHART_GRID_VISIBILITY_CHANGED: 'chart:grid_visibility_changed',
    CHART_ZEROS_CHANGED: 'chart:zeros_changed',

    // Counter Events
    COUNTER_ENTRY_DATE_CHANGED: 'counter:entry_date_changed',
    COUNTER_SHOW: 'counter:show',
    COUNTER_HIDE: 'counter:hide',

    // Fullscreen Events
    FULLSCREEN_TOGGLE: 'ui:fullscreen_toggle',

    // Zoom Events (transient interaction state, not in EVENT_CATEGORY_MAP -
    // these never mutate chartState, just tell other modules zoom is armed/engaged)
    ZOOM_ACTIVATED: 'ui:zoom_activated',
    ZOOM_DEACTIVATED: 'ui:zoom_deactivated',

    CHART_CLICKED: 'chart:clicked',
    CHART_POINTER_MOVED: 'chart:pointer_moved',
    CHART_POINTER_LEFT: 'chart:pointer_left',

    // Credit Events
    CREDITS_UPDATED: 'credits:updated',

    CHART_URL_UPDATED: 'chart:url_updated',

    // Chart-level general-purpose notes (chartState.notes)
    CHART_NOTES_CHANGED: 'chart:notes_changed',

    // Undo/Redo Events (not in EVENT_CATEGORY_MAP — these are notifications about
    // the undo stack itself, not chartState mutations to persist)
    UNDO_PERFORMED: 'undo:performed',
    REDO_PERFORMED: 'undo:redo_performed',
    UNDO_STACK_CHANGED: 'undo:stack_changed',

    // Storage Events
    STORAGE_CHART_LOADED: 'storage:chart_loaded',
    STORAGE_CHART_SAVED: 'storage:chart_saved',
    STORAGE_CHART_DELETED: 'storage:chart_deleted',
    STORAGE_ERROR: 'storage:error',
    STORAGE_SAVE_REQUESTED: 'storage:save_requested',

    // Sync Events
    SYNC_READY: 'sync:ready',
    SYNC_SERVER_RECONNECTED: 'sync:server_reconnected',
    SYNC_CHART_UPDATED: 'sync:chart_updated',
    SYNC_CHART_REMOVED: 'sync:chart_removed',
    SYNC_GROUPS_CHANGED: 'sync:groups_changed',
    SYNC_UNSENT_CHANGES: 'sync:unsent_changes',
    ACTIVE_IDENTITY_CHANGED: 'sync:active_identity_changed',
    IDENTITY_KEYS_MIGRATED: 'sync:identity_keys_migrated',
    IDENTITY_RENAMED: 'sync:identity_renamed',
    USER_PREFERENCE_CHANGED: 'sync:user_preference_changed',

    DATA_IMPORT_STARTED: 'data:import_started',
    DATA_IMPORT_FILE_PARSED: 'data:import_file_parsed',
    DATA_IMPORT_COMPLETED: 'data:import_completed',
    DATA_IMPORT_FAILED: 'data:import_failed'
};

export const EVENT_CATEGORIES = {
    STATE_MUTATING: 'category:state_mutating',
    PRESENTATION: 'category:presentation'
};

const EVENT_CATEGORY_MAP = {
    // Data mutations
    [EVENTS.DATA_ENTRY_SUBMITTED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.DATA_ENTRY_UPDATED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.DATA_ENTRY_DELETED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.DATA_START_DATE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.DATA_BIN_DAY_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.SILO_ALLOCATION_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.SILO_LABEL_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.SILO_LABEL_LAYOUT_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.SILO_MODE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],

    // Line saves
    [EVENTS.LINE_PHASE_SAVED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_PHASE_STYLE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_AIM_SAVED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_AIM_STYLE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_CEL_SAVED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_CEL_STYLE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_CEL_SETTINGS_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_EDITED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_REMOVED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.NOTE_SAVED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.LINE_VISIBILITY_CHANGED]: [EVENT_CATEGORIES.PRESENTATION],

    [EVENTS.COUNT_SERIES_ADDED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.COUNT_SERIES_REMOVED]: [EVENT_CATEGORIES.STATE_MUTATING],

    [EVENTS.FAN_VISIBILITY_CHANGED]: [EVENT_CATEGORIES.PRESENTATION],
    [EVENTS.FAN_POSITION_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],

    // Chart settings
    [EVENTS.CHART_NAME_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CHART_FIELDS_REPLACED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CHART_WINDOW_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.Y_DECADES_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CELERATION_ZOOM_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CHART_HEIGHT_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CHART_TYPE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CHART_GRID_VISIBILITY_CHANGED]: [EVENT_CATEGORIES.PRESENTATION],
    [EVENTS.CHART_ZEROS_CHANGED]: [EVENT_CATEGORIES.PRESENTATION],

    [EVENTS.SERIES_VISIBILITY_CHANGED]: [EVENT_CATEGORIES.PRESENTATION],

    [EVENTS.DATA_IMPORT_COMPLETED]: [EVENT_CATEGORIES.STATE_MUTATING],

    // UI state changes
    [EVENTS.UI_TRACE_STYLE_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.UI_LEGEND_RENDER]: [EVENT_CATEGORIES.PRESENTATION],
    [EVENTS.UI_LEGEND_VISIBILITY_CHANGED]: [EVENT_CATEGORIES.PRESENTATION],

    [EVENTS.CREDITS_UPDATED]: [EVENT_CATEGORIES.STATE_MUTATING],

    [EVENTS.CHART_URL_UPDATED]: [EVENT_CATEGORIES.STATE_MUTATING],
    [EVENTS.CHART_NOTES_CHANGED]: [EVENT_CATEGORIES.STATE_MUTATING]
};

class EventBus {
    constructor(name = 'EventBus') {
        this.name = name;
        this.subscribers = new Map();
        this.categorySubscribers = new Map();
        this.debug = {
            init: false,
            subscribe: false,
            emit: false,
            all: false
        };
    }

    /**
     * @param {string} event
     * @param {Function} callback
     * @param {boolean} hasData
     */
    subscribe(event, callback, hasData = false) {
        if (this.debug.all || this.debug.subscribe) {
            console.log(`[${this.name}] subscribe: ${event}`);
        }

        if (!this.subscribers.has(event)) {
            this.subscribers.set(event, []);
        }

        this.subscribers.get(event).push({ callback, hasData });
    }

    /**
     * @param {string} category
     * @param {Function} callback
     * @param {boolean} hasData
     */
    subscribeToCategory(category, callback, hasData = false) {
        if (this.debug.all || this.debug.subscribe) {
            console.log(`[${this.name}] subscribeToCategory: ${category}`);
        }

        if (!this.categorySubscribers.has(category)) {
            this.categorySubscribers.set(category, []);
        }

        this.categorySubscribers.get(category).push({ callback, hasData });
    }

    /**
     * @param {string} event
     * @param {*} data
     * @returns {*}
     */
    emit(event, data = null) {
        if (this.debug.all || this.debug.emit) {
            console.log(`[${this.name}] emit: ${event}`, data);
        }

        let result = null;

        // Notify direct subscribers
        if (this.subscribers.has(event)) {
            for (const { callback, hasData } of this.subscribers.get(event)) {
                try {
                    result = hasData ? callback(data) : callback();
                } catch (error) {
                    console.error(`[${this.name}] Error in ${event}:`, error);
                }
            }
        }

        // Notify category subscribers
        const categories = EVENT_CATEGORY_MAP[event];
        if (categories) {
            for (const category of categories) {
                if (this.categorySubscribers.has(category)) {
                    for (const { callback, hasData } of this.categorySubscribers.get(category)) {
                        try {
                            result = hasData ? callback({ event, data }) : callback();
                        } catch (error) {
                            console.error(`[${this.name}] Error in category ${category} for ${event}:`, error);
                        }
                    }
                }
            }
        }

        return result;
    }

    /** @returns {string[]} */
    getEventNames() {
        return Array.from(this.subscribers.keys());
    }

    /** @param {Object} options */
    setDebug(options) {
        Object.assign(this.debug, options);
    }
}

export const eventBus = new EventBus('SCC');
