import globals from 'globals';
import vitest from '@vitest/eslint-plugin';
import noCopyOntoIteratedKeys from './build/eslint/no-copy-onto-iterated-keys.mjs';

// Unit test files that still use done callbacks (DONE_CALLBACK_FILES) or contain tests without an
// assertion (NO_EXPECT_FILES). The area PRs of #5210 convert them; these lists only shrink.
const DONE_CALLBACK_FILES = [
    'test/unit/test/dash/dash.SegmentBaseLoader.js',
    'test/unit/test/dash/dash.WebSegmentBaseLoader.js',
    'test/unit/test/dash/dash.controllers.RepresentationController.js',
    'test/unit/test/streaming/streaming.MediaPlayer.js',
    'test/unit/test/streaming/streaming.controllers.EventController.js',
    'test/unit/test/streaming/streaming.controllers.FragmentController.js',
    'test/unit/test/streaming/streaming.controllers.MediaController.js',
    'test/unit/test/streaming/streaming.controllers.MediaSourceController.js',
    'test/unit/test/streaming/streaming.controllers.PlaybackControllers.js',
    'test/unit/test/streaming/streaming.controllers.SourceBufferSink.js',
    'test/unit/test/streaming/streaming.controllers.TimeSyncController.js',
    'test/unit/test/streaming/streaming.models.MetricsModel.js',
    'test/unit/test/streaming/streaming.utils.CapabilitiesFilter.js'
];
const NO_EXPECT_FILES = [
    'test/unit/test/dash/dash.SegmentBaseLoader.js',
    'test/unit/test/dash/dash.WebSegmentBaseLoader.js',
    'test/unit/test/dash/dash.controllers.ContentSteeringController.js',
    'test/unit/test/reference-player/refplayer.SettingsPanel.js',
    'test/unit/test/streaming/streaming.controllers.CatchupController.js',
    'test/unit/test/streaming/streaming.controllers.FragmentController.js',
    'test/unit/test/streaming/streaming.controllers.GapController.js',
    'test/unit/test/streaming/streaming.controllers.MediaController.js',
    'test/unit/test/streaming/streaming.controllers.MediaSourceController.js',
    'test/unit/test/streaming/streaming.controllers.PlaybackControllers.js',
    'test/unit/test/streaming/streaming.controllers.ServiceDescriptionController.js',
    'test/unit/test/streaming/streaming.controllers.SourceBufferSink.js',
    'test/unit/test/streaming/streaming.controllers.TimeSyncController.js'
];

// A typed array may be a view on a part of its buffer, so its .buffer can hold bytes outside the view
const VIEW_BUFFER_SELECTORS = [{
    selector: 'ConditionalExpression[test.callee.object.name="ArrayBuffer"][test.callee.property.name="isView"] > MemberExpression.consequent[property.name="buffer"]',
    message: 'A view can cover only a part of its buffer. Use Utils.bufferSourceToArrayBuffer() to copy only its bytes.'
}, {
    selector: 'IfStatement[test.callee.object.name="ArrayBuffer"][test.callee.property.name="isView"] AssignmentExpression > MemberExpression.right[property.name="buffer"]',
    message: 'A view can cover only a part of its buffer. Use Utils.bufferSourceToArrayBuffer() to copy only its bytes.'
}];

// instanceof is false for a buffer or view created in another window, such as the init data of a video element in a
// same-origin iframe. Tests create their own buffers, so this applies to src/ only.
const OTHER_WINDOW_SELECTORS = [{
    selector: 'BinaryExpression[operator="instanceof"][right.name=/^(ArrayBuffer|SharedArrayBuffer|DataView|(Int|Uint|Float|BigInt|BigUint)[0-9]+(Clamped)?Array)$/]',
    message: 'instanceof is false for a buffer or view of another window, such as an iframe. Use Utils.isArrayBuffer() or ArrayBuffer.isView().'
}];

export default [{
    languageOptions: {
        globals: {
            ...globals.browser,
            ...globals.mocha,
            ...globals.node,
            dashjs: true,
            ManagedMediaSource: true,
            WebKitMediaSource: true,
            MediaSource: true,
            WebKitMediaKeys: true,
            MSMediaKeys: true,
            MediaKeys: true,
            google: true,
        },

        ecmaVersion: 2020,
        sourceType: 'module',

        parserOptions: {
            parser: '@babel/eslint-parser',
            requireConfigFile: false,
        },
    },

    rules: {
        'no-caller': 2,
        'no-undef': 2,
        'no-unused-vars': [
            'error',
            {
                vars: 'all',
                args: 'after-used',
                ignoreRestSiblings: true,
                caughtErrors: 'none' // Allow unused variables in catch blocks
            }
        ],
        'no-use-before-define': 0,
        strict: 0,
        'no-loop-func': 0,
        'no-multi-spaces': 'error',

        'keyword-spacing': ['error', {
            before: true,
            after: true,
        }],

        quotes: ['error', 'single', {
            allowTemplateLiterals: true,
        }],

        indent: ['error', 4, {
            SwitchCase: 1,
        }],

        curly: ['error', 'all'],

        'space-infix-ops': ['error', {
            int32Hint: true,
        }],
        'no-unreachable': 'error',
        'max-len': ['error', {
            code: 120,
            ignoreUrls: true,
            ignoreStrings: true,
            ignoreTemplateLiterals: true,
            ignoreRegExpLiterals: true,
            // JSDoc cannot parse [name=default] split across lines
            ignorePattern: '^\\s*\\* @property ',
        }],
        'no-restricted-syntax': ['error', ...VIEW_BUFFER_SELECTORS],
        'dashjs/no-copy-onto-iterated-keys': 'error',
    },
    plugins: { dashjs: { rules: { 'no-copy-onto-iterated-keys': noCopyOntoIteratedKeys } } },
}, {
    // Known case, remove when #5308 is fixed
    files: ['src/dash/DashMetrics.js'],
    rules: { 'dashjs/no-copy-onto-iterated-keys': 'off' }
}, {
    files: ['src/**/*.js'],
    rules: {
        'no-restricted-syntax': ['error', ...VIEW_BUFFER_SELECTORS, ...OTHER_WINDOW_SELECTORS],
    },
}, {
    // Unit test conventions, see test/unit/README.md
    files: ['test/unit/**/*.js'],
    plugins: { vitest },
    rules: {
        'vitest/no-focused-tests': 'error',
        'vitest/no-disabled-tests': 'error',
        'vitest/no-commented-out-tests': 'error',
        'vitest/no-identical-title': 'error',
        'vitest/no-duplicate-hooks': 'error',
        'vitest/no-conditional-tests': 'error',
        'vitest/no-standalone-expect': 'error',
        'vitest/no-import-node-test': 'error',
        'vitest/valid-describe-callback': 'error',
        'vitest/valid-expect': 'error',
        // Table-driven tests pass the title as a variable
        'vitest/valid-title': ['error', { allowArguments: true }],
        'vitest/no-done-callback': 'error',
        'vitest/expect-expect': ['error', { assertFunctionNames: ['expect', 'sinon.assert.*'] }],
        'no-restricted-imports': ['error', {
            paths: [
                { name: 'chai-spies', message: 'Use vi.fn() or vi.spyOn() from vite-plus/test.' },
                { name: 'chai', importNames: ['assert', 'should'], message: 'Use expect.' }
            ]
        }],
        'no-restricted-properties': ['error',
            { object: 'chai', property: 'assert', message: 'Use expect.' },
            { object: 'chai', property: 'should', message: 'Use expect.' },
            // Module mocks depend on request interception in browser mode, which is not reliable under load
            { object: 'vi', property: 'mock', message: 'Use FactoryMaker.extend(), vi.spyOn() or the real module.' },
            { object: 'vi', property: 'doMock', message: 'Use FactoryMaker.extend(), vi.spyOn() or the real module.' },
            { object: 'vitest', property: 'mock', message: 'Use FactoryMaker.extend(), vi.spyOn() or the real module.' },
            { object: 'vitest', property: 'doMock', message: 'Use FactoryMaker.extend(), vi.spyOn() or the real module.' }
        ]
    }
}, {
    files: DONE_CALLBACK_FILES,
    rules: { 'vitest/no-done-callback': 'off' }
}, {
    files: NO_EXPECT_FILES,
    rules: { 'vitest/expect-expect': 'off' }
}];
