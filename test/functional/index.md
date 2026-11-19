# Description

The `functional-karma` testsuite implements functional tests using the Karma Testrunner. Functional tests are used to
test player functionality such as play, pause and seek.

# Structure

The source files are placed in multiple folders:

* `adapter`: Adapter classes that implement additional logic to run a test. For instance the `DashJsAdapter.js` serves
  as a wrapper around dash.js functionality.
* `config`: Test configuration files that define a set of testcases to be executed. The target configuration file is
  imported in `Utils.js`
* `content`: Contains static MPDs that serve as input for testcases.
* `helper`: Helper classes that define constant values and filter the relevant testvectors for a specific testcase.
* `results`: The summary of the test results is placed in this folder.
* `test`: The implementation of the testcases.
* `view`: Customized view for the test execution including a video element.

# Configuration
The main configuration for the test execution is defined in `karma.functional.conf.js`. To adjust the list of
testvectors or the testcases the existing `config/content.js` can be adjusted. As an alternative, include a different
configuration file in `src/Utils.js`. Future additions to the test framework should allow definition of the testfile
to be used directly via command line parameters.

# Test Execution
To execute the functional tests run the following steps:

1. `npm install` to install all dependencies
2. `npm run build` to build the `dist` files of dash.js. 
3. `npm run test-functional-mocha` to execute the tests.
4. The results will be available after the test execution in `test/functional-karma/results`

# Dodge timing test
For the opt-in traffic analysis defense module Dodge: 
`test/dodge/defense-timing.js` checks that members of an anonymity set send their requests at the same times, not
only with the same sizes. It plays members made from one source by rewriting decode times (holes in the video or
the audio, a shorter presentation, segments of different sizes appended at a buffer directive or through a quality
override) from a local, rate-controlled origin (`lib/dodge-timing/origin.cjs`, a karma middleware that the stream
file turns on) and compares the sessions request-by-request against a calibration pair and an undefended positive
control. Run it alone, one browser at a time, after `npm run build`:

```
DODGE_TIMING_CACHE=/path/to/cache npx karma start test/functional/config/karma.functional.conf.cjs \
    --configfile=local-timing --streamsfile=dodge-timing
```

The origin downloads the content it needs (about 34 MB of Akamai's Big Buck Bunny) into the cache on first use.
`DODGE_TIMING_OUT`, if set, is a directory where it writes each session's full record for analysis.
