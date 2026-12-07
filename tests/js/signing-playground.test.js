const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { File } = require('node:buffer');
const { webcrypto, createHash } = require('node:crypto');
const coordinates = require('../../resources/js/signature-coordinates');

function fixture(contents, beforePageLoad = () => {}, sampleBlob = async () => new Blob([contents]), pagesFor = () => null, documentGate = async () => {}) {
    const nodes = new Map();
    function node() {
        const classes = new Set();
        return { value: '', files: [], style: {}, dataset: {}, firstChild: {}, checked: false, classes,
            classList: { toggle(name, force) { if (force) classes.add(name); else classes.delete(name); }, add() {}, remove() {} }, handlers: {},
            addEventListener(name, handler) { this.handlers[name] = handler; },
            setAttribute() {}, removeAttribute() {}, replaceChildren() {}, append() {}, focus() {},
            getContext() { return {}; },
            getBoundingClientRect() { return {left: 0, top: 0, width: 595, height: 842}; },
            setPointerCapture() {}, contains() { return false; },
        };
    }
    const get = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
    const form = get('signing-playground');
    get('signing-api-examples').querySelector = () => get('prepare-example');
    get('prepare-example').textContent = JSON.stringify({
        signature_redirect: 'https://demo.example/return',
        show_visual: true,
        files: [{ fileName: 'example.pdf', mimeType: 'application/pdf', fileContent: '<file content>' }],
    });
    let selectedFormat = 'pdf';
    const options = ['pdf', 'asice', 'enveloped-xades'].map(value => {
        const option = node();
        option.value = value;
        option.click = () => {
            selectedFormat = value;
            option.handlers.change();
        };
        return option;
    });
    for (const option of options) {
        Object.defineProperty(option, 'checked', { set(checked) { if (checked) selectedFormat = option.value; } });
    }
    const optionFor = value => options.find(option => option.value === value);
    get('unsigned_file').dispatchEvent = event => get('unsigned_file').handlers[event.type]();
    const automatic = get('automatic');
    automatic.dataset.preset = 'auto';
    const pdfSample = get('pdf-sample');
    pdfSample.dataset = {
        sampleFile: '/samples/eideasy-sample-1.pdf', formatChoice: 'pdf',
        filename: 'eideasy-sample-1.pdf', mime: 'application/pdf',
    };
    const twoPdfSample = get('two-pdf-sample');
    twoPdfSample.dataset = {
        sampleFile: '/samples/eideasy-sample-1.pdf|/samples/eideasy-sample-2.pdf', formatChoice: 'pdf',
        filename: 'eideasy-sample-1.pdf|eideasy-sample-2.pdf', mime: 'application/pdf',
    };
    const xmlSample = get('xml-sample');
    xmlSample.dataset = {
        sampleFile: '/samples/sample-invoice.xml', formatChoice: 'enveloped-xades',
        filename: 'sample-invoice.xml', mime: 'application/xml',
    };
    const levels = ['simple', 'advanced', 'qualified'].map(value => {
        const level = get('level-' + value);
        level.value = value;
        level.checked = true;
        return level;
    });
    form.querySelectorAll = selector => {
        if (selector === 'input[name="allowed_signature_levels[]"]') return levels;
        if (selector === 'input[name="containerType"]') return options;
        if (selector === '[data-preset]') return [automatic];
        if (selector === '[data-sample-file]') return [pdfSample, twoPdfSample, xmlSample];
        return [];
    };
    form.querySelector = selector => {
        if (selector.includes(':checked + span')) return { textContent: selectedFormat };
        if (selector.includes(':checked')) return optionFor(selectedFormat);
        const match = selector.match(/\[value="([^"]+)"\]/);
        return match ? optionFor(match[1]) : get(selector);
    };
    get('signType').options = [{ text: 'eID Easy signing page' }];
    get('signType').selectedIndex = 0;
    get('pdf_x').value = '900'; get('pdf_y').value = '900';
    get('pdf_page').value = '9';
    get('placement-document-fingerprint').value = createHash('sha256').update(contents).digest('hex');
    get('preview-stage').clientWidth = 700;
    const loadedPages = [];
    const tasks = [];
    // pagesFor(data) may return the page views of a specific PDF, e.g. [[0, 0, 300, 400]].
    const documentFor = data => {
        const views = pagesFor(Buffer.from(data)) || [[0, 0, 595, 842], [0, 0, 595, 842]];
        return { numPages: views.length, destroy() {}, getPage: async number => pageFor(views[number - 1], number) };
    };
    const pageFor = async (view, number) => {
        loadedPages.push(number);
        await beforePageLoad(number);
        return { view, getViewport: () => ({ width: 595, height: 842,
            convertToViewportRectangle: rectangle => rectangle, convertToPdfPoint: (x, y) => [x, y] }),
            render: () => ({ promise: Promise.resolve(), cancel() {} }) };
    };
    const source = fs.readFileSync(require.resolve('../../resources/js/signing-playground'), 'utf8')
        .replace(/await import\([^;]+\);/, 'await Promise.resolve(pdfjsStub);');
    vm.runInNewContext(source, { require: () => ({ ...coordinates, documentFingerprint: file => coordinates.documentFingerprint(file, webcrypto) }),
        document: { getElementById: id => id === 'validation-errors' ? null : get(id), createElement: node },
        window: { innerWidth: 1200, addEventListener() {} },
        fetch: async () => ({ ok: true, blob: sampleBlob }),
        File,
        Event,
        DataTransfer: class {
            files = [];
            items = { add: file => this.files.push(file) };
        },
        pdfjsStub: { GlobalWorkerOptions: {}, getDocument: ({ data }) => {
            const task = { destroyed: false, destroy() { this.destroyed = true; } };
            task.promise = documentGate(data).then(() => documentFor(data));
            tasks.push(task);
            return task;
        } },
    });
    async function select(data) {
        get('unsigned_file').files = [{ name: 'same-name.pdf', type: 'application/pdf', size: data.length,
            arrayBuffer: async () => data }];
        await get('unsigned_file').handlers.change();
    }
    async function selectMany(...documents) {
        get('unsigned_file').files = documents.map((data, index) => ({ name: `document-${index + 1}.pdf`, type: 'application/pdf',
            size: data.length, arrayBuffer: async () => data }));
        await get('unsigned_file').handlers.change();
    }
    return { get, select, selectMany, loadedPages, optionFor, tasks };
}

test('same upload after validation restores and bounds-checks coordinates and page', async () => {
    const original = Buffer.from('%PDF original document');
    const app = fixture(original);
    const selecting = app.select(original);
    assert.equal(app.get('start-signing').disabled, true);
    let prevented = false;
    app.get('signing-playground').handlers.submit({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    await selecting;
    assert.equal(app.get('pdf_x').value, '900');
    assert.equal(app.get('pdf_y').value, '900');
    assert.equal(app.get('pdf_page').value, 2);
    assert.equal(app.get('pdf_page_index').value, 1);
    assert.deepEqual(app.loadedPages, [2]);
    assert.equal(app.get('start-signing').disabled, true);
    assert.equal(app.get('signature-marker').classes.has('placement-invalid'), true);
    app.get('automatic').handlers.click();
    assert.equal(app.get('start-signing').disabled, false);
});

test('dragging into a corner marks the placement red and blocks submission until moved back', async () => {
    const original = Buffer.from('%PDF original document');
    const app = fixture(original);
    await app.select(original);
    app.get('automatic').handlers.click();
    const paper = app.get('pdf-page');
    paper.handlers.pointerdown({ clientX: 50, clientY: 50, button: 0, preventDefault() {} });
    paper.handlers.pointermove({ clientX: 3, clientY: 790 });
    assert.equal(app.get('start-signing').disabled, true);
    assert.equal(app.get('signature-marker').classes.has('placement-invalid'), true);
    assert.match(app.get('placement-error').textContent, /dashed safe area/);
    let prevented = false;
    app.get('signing-playground').handlers.submit({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);

    paper.handlers.pointermove({ clientX: 30, clientY: 120 });
    assert.equal(app.get('start-signing').disabled, false);
    assert.equal(app.get('signature-marker').classes.has('placement-invalid'), false);
    assert.equal(app.get('placement-error').hidden, true);
});

test('different PDF with the same name resets restored placement', async () => {
    const app = fixture(Buffer.from('%PDF original document'));
    await app.select(Buffer.from('%PDF different content'));
    assert.equal(app.get('pdf_x').value, '');
    assert.equal(app.get('pdf_y').value, '');
    assert.equal(app.get('pdf_page').value, 1);
    assert.equal(app.get('pdf_page_index').value, 0);
    assert.deepEqual(app.loadedPages, [1]);
});

test('shipped playground bundle initializes without module-format errors', () => {
    const bundle = fs.readFileSync(require.resolve('../../public/js/signing-playground.js'), 'utf8');
    assert.doesNotThrow(() => vm.runInNewContext(bundle, { document: { getElementById: () => null } }));
});

test('format suggestion switches incompatible selections without replacing the files', async () => {
    const app = fixture(Buffer.from('%PDF test'));
    const input = app.get('unsigned_file');
    const suggestion = app.get('suggested-format');

    app.optionFor('enveloped-xades').click();
    await app.select(Buffer.from('%PDF test'));
    assert.equal(suggestion.textContent, 'Switch to PDF');
    suggestion.handlers.click();
    assert.equal(suggestion.hidden, true);
    assert.equal(input.files[0].name, 'same-name.pdf');

    const files = [...input.files, { name: 'notes.txt', size: 12 }];
    input.files = files;
    await input.handlers.change();
    assert.equal(suggestion.textContent, 'Switch to ASiC-E');
    suggestion.handlers.click();
    assert.equal(app.get('file-feedback').hidden, true);
    assert.equal(input.files, files);
});

test('a PDF selected under ASiC-E retains its fingerprint after switching to PDF', async () => {
    const original = Buffer.from('%PDF original document');
    const app = fixture(original);
    app.optionFor('asice').click();
    await app.select(original);
    assert.equal(app.get('placement-document-fingerprint').value, createHash('sha256').update(original).digest('hex'));
    app.optionFor('pdf').click();
    assert.equal(app.get('start-signing').disabled, true);
});

test('submission waits for the new page and its placement bounds', async () => {
    const original = Buffer.from('%PDF original document');
    let finishPage;
    const pageReady = new Promise(resolve => { finishPage = resolve; });
    const app = fixture(original, number => number === 2 ? pageReady : undefined);
    app.get('pdf_page').value = '1';
    await app.select(original);
    app.get('automatic').handlers.click();

    const changing = app.get('next-page').handlers.click();
    assert.equal(app.get('start-signing').disabled, true);
    assert.equal(app.get('pdf_page_index').value, 0);
    let prevented = false;
    app.get('signing-playground').handlers.submit({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);

    finishPage();
    await changing;
    assert.equal(app.get('pdf_page_index').value, 1);
    assert.equal(app.get('start-signing').disabled, false);
});

test('sample PDF selection replaces the XML-only file picker filter', async () => {
    const app = fixture(Buffer.from('%PDF sample'));
    app.optionFor('enveloped-xades').click();
    assert.equal(app.get('unsigned_file').accept, '.xml,text/xml,application/xml');

    const sampleButton = app.get('pdf-sample');
    await sampleButton.handlers.click({ currentTarget: sampleButton });
    assert.equal(app.get('unsigned_file').files[0].name, 'eideasy-sample-1.pdf');
    assert.equal(app.get('unsigned_file').accept, '.pdf,application/pdf');
});

test('the two-PDF sample loads both PDFs', async () => {
    const app = fixture(Buffer.from('%PDF sample'));
    const sampleButton = app.get('two-pdf-sample');
    await sampleButton.handlers.click({ currentTarget: sampleButton });
    // The sample dispatches a change event; let its asynchronous handler finish.
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(Array.from(app.get('unsigned_file').files, file => file.name), ['eideasy-sample-1.pdf', 'eideasy-sample-2.pdf']);
    assert.equal(app.get('file-error').textContent, '');
    app.get('automatic').handlers.click();
    assert.equal(app.get('start-signing').disabled, false);

    const flow = app.get('signType');
    flow.value = 'digest';
    flow.handlers.change();
    assert.equal(sampleButton.hidden, false);
    assert.equal(app.get('file-error').textContent, '');
});

test('several PDFs can be signed with digest signing', async () => {
    const first = Buffer.from('%PDF first');
    const app = fixture(first);
    const flow = app.get('signType');
    flow.value = 'digest';
    flow.handlers.change();
    await app.selectMany(first, Buffer.from('%PDF second'));
    assert.equal(app.get('pdf-page').hidden, false);
    assert.equal(app.get('file-error').textContent, '');
    assert.equal(app.get('start-signing').disabled, false);
});

test('replacing a selection cancels the PDFs still being opened', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const slow = Buffer.from('%PDF slow');
    const app = fixture(slow, undefined, undefined, undefined, data => Buffer.from(data).equals(slow) ? gate : Promise.resolve());
    const opening = app.selectMany(slow, Buffer.from('%PDF other'));
    while (app.tasks.length < 2) await new Promise(resolve => setTimeout(resolve, 0));

    await app.select(Buffer.from('%PDF replacement'));
    assert.deepEqual(app.tasks.slice(0, 2).map(task => task.destroyed), [true, true]);
    assert.equal(app.tasks[2].destroyed, false);
    release();
    await opening;
    assert.equal(app.get('pdf-page').hidden, false);
});

test('a PDF batch limits pages and placement to what fits every PDF', async () => {
    const twoPages = Buffer.from('%PDF two pages');
    const smallPage = Buffer.from('%PDF small page');
    const app = fixture(twoPages, undefined, undefined, data => data.equals(smallPage) ? [[0, 0, 300, 400]] : null);
    await app.selectMany(twoPages, smallPage);
    // Page 2 exists only in the first PDF, so the shared page index stays on page 1.
    assert.equal(app.get('pdf_page').max, 1);
    assert.equal(app.get('pdf_page').value, 1);
    assert.equal(app.get('next-page').disabled, true);

    // Fits the first PDF's page but not the smaller second PDF.
    app.get('pdf_x').value = '400'; app.get('pdf_y').value = '50';
    app.get('pdf_x').handlers.input();
    assert.match(app.get('placement-error').textContent, /safe area/);
    assert.equal(app.get('start-signing').disabled, true);

    app.get('pdf_x').value = '50';
    app.get('pdf_x').handlers.input();
    assert.equal(app.get('placement-error').textContent, '');
    assert.equal(app.get('start-signing').disabled, false);
});

test('the XML sample replaces a PDF and selects a compatible output format', async () => {
    const original = Buffer.from('%PDF original');
    const app = fixture(original, undefined, async () => new Blob(['<sampleInvoice/>']));
    await app.select(original);

    const xml = app.get('xml-sample');
    await xml.handlers.click({ currentTarget: xml });
    const files = app.get('unsigned_file').files;
    assert.equal(files.length, 1);
    assert.equal(files[0].name, 'sample-invoice.xml');
    assert.equal(files[0].type, 'application/xml');
    assert.equal(app.get('unsigned_file').accept, '.xml,text/xml,application/xml');
    assert.equal(app.get('file-feedback').hidden, true);

    const flow = app.get('signType');
    flow.value = 'digest';
    flow.handlers.change();
    assert.equal(xml.hidden, true);
    assert.equal(app.get('pdf-sample').hidden, false);
    assert.equal(app.get('unsigned_file').accept, '');
});

test('a late sample download keeps the newer file and output format', async () => {
    let completeDownload;
    const blob = new Promise(resolve => { completeDownload = resolve; });
    const original = Buffer.from('%PDF original');
    const app = fixture(original, undefined, () => blob);
    const sampleButton = app.get('pdf-sample');
    const downloading = sampleButton.handlers.click({ currentTarget: sampleButton });
    app.optionFor('asice').click();
    await app.select(original);
    completeDownload(new Blob(['%PDF sample']));
    await downloading;
    assert.equal(app.get('unsigned_file').files[0].name, 'same-name.pdf');
    assert.equal(app.get('unsigned_file').accept, '');
    assert.equal(sampleButton.disabled, false);
});

test('changing only the output format cancels a pending sample download', async () => {
    let completeDownload;
    const blob = new Promise(resolve => { completeDownload = resolve; });
    const app = fixture(Buffer.from('%PDF original'), undefined, () => blob);
    const sampleButton = app.get('pdf-sample');
    const downloading = sampleButton.handlers.click({ currentTarget: sampleButton });
    app.optionFor('enveloped-xades').click();
    completeDownload(new Blob(['%PDF sample']));
    await downloading;
    assert.equal(app.get('unsigned_file').files.length, 0);
    assert.equal(app.get('unsigned_file').accept, '.xml,text/xml,application/xml');
});

test('changing the signing flow keeps its compatible format when a sample download is pending', async () => {
    let completeDownload;
    const blob = new Promise(resolve => { completeDownload = resolve; });
    const app = fixture(Buffer.from('%PDF original'), undefined, () => blob);
    app.optionFor('enveloped-xades').click();

    const sampleButton = app.get('pdf-sample');
    const downloading = sampleButton.handlers.click({ currentTarget: sampleButton });
    const flow = app.get('signType');
    flow.value = 'digest';
    flow.handlers.change();
    assert.equal(app.get('unsigned_file').accept, '');

    completeDownload(new Blob(['%PDF sample']));
    await downloading;
    assert.equal(app.get('unsigned_file').files.length, 0);
    assert.equal(app.get('unsigned_file').accept, '');
    assert.equal(sampleButton.disabled, false);
});

test('PDF digest signing keeps the preview and disables appearance controls', async () => {
    const original = Buffer.from('%PDF original');
    const app = fixture(original);
    await app.select(original);
    const flow = app.get('signType');
    flow.value = 'digest';
    flow.handlers.change();
    assert.equal(app.get('pdf-page').hidden, false);
    assert.equal(app.get('appearance-controls').disabled, true);
    assert.equal(app.get('signature-marker').hidden, true);
    assert.equal(app.get('digest-appearance-note').hidden, false);

    flow.value = 'external';
    flow.handlers.change();
    assert.equal(app.get('appearance-controls').disabled, false);
    assert.equal(app.get('signature-marker').hidden, false);
    assert.equal(app.get('digest-appearance-note').hidden, true);
});

test('automatic placement preserves a manually selected page without a preview', async () => {
    const app = fixture(Buffer.from('%PDF test'));
    const page = app.get('pdf_page');
    page.value = '3';
    await page.handlers.change();
    app.get('automatic').handlers.click();
    assert.equal(app.get('pdf_x').value, '');
    assert.equal(app.get('pdf_y').value, '');
    assert.equal(page.value, '3');
    assert.equal(app.get('pdf_page_index').value, 2);
});

test('request examples reflect placement, files and invitations without showing private input', async () => {
    const original = Buffer.from('%PDF example');
    const app = fixture(original);
    await app.select(original);
    const examples = app.get('signing-api-examples');
    const code = app.get('prepare-example');
    const body = () => JSON.parse(code.textContent);
    const edit = (field, value) => {
        const control = app.get(field);
        control.value = value;
        control.handlers.input();
    };
    examples.open = true;
    examples.handlers.toggle();

    assert.equal(body().signer, undefined);
    assert.equal(body().files[0].fileName, 'file-1.pdf');
    assert.doesNotMatch(code.textContent, /same-name\.pdf/);
    edit('simple_firstname', 'Private-name');
    assert.equal(body().signer, undefined);
    edit('simple_email', 'private@example.test');
    edit('simple_sms', '+15005550006');
    edit('redirect_uri', 'https://private.example.test/secret');
    assert.deepEqual(body().signer, {
        send_now: false,
        first_name: '<signer first name>',
        last_name: null,
        contacts: [
            { type: 'email', value: '<signer email>' },
            { type: 'sms', value: '<signer mobile number>' },
        ],
    });
    assert.equal(body().signature_redirect, 'https://your-app.example/complete');
    assert.doesNotMatch(code.textContent, /private|15005550006/i);

    edit('pdf_x', '30');
    edit('pdf_y', '40');
    assert.deepEqual(body().visual_coordinates, { x: 30, y: 40, page: 1 });
    app.get('automatic').handlers.click();
    assert.deepEqual(body().visual_coordinates, { page: 1 });
    const hide = app.get('hide_pdf_visual');
    hide.checked = true;
    hide.handlers.change();
    assert.equal(body().show_visual, false);
    assert.equal(body().visual_coordinates, undefined);

    edit('simple_email', '');
    assert.deepEqual(body().signer.contacts, [{ type: 'sms', value: '<signer mobile number>' }]);
    edit('simple_sms', '');
    edit('redirect_uri', '');
    assert.equal(body().signer, undefined);
    assert.equal(body().signature_redirect, 'https://demo.example/return');
});

test('signature levels limit the prepare request only when some levels are deselected', async () => {
    const contents = Buffer.from('%PDF levels');
    const app = fixture(contents);
    await app.select(contents);
    const examples = app.get('signing-api-examples');
    const body = () => JSON.parse(app.get('prepare-example').textContent);
    const toggle = (value, checked) => {
        const level = app.get('level-' + value);
        level.checked = checked;
        level.handlers.change();
    };
    app.get('pdf_x').value = '';
    app.get('pdf_y').value = '';
    app.get('pdf_x').handlers.input();
    examples.open = true;
    examples.handlers.toggle();

    assert.equal(body().allowed_signature_levels, undefined);
    toggle('simple', false);
    assert.deepEqual(body().allowed_signature_levels, ['advanced', 'qualified']);
    toggle('advanced', false);
    assert.deepEqual(body().allowed_signature_levels, ['qualified']);
    assert.equal(app.get('start-signing').disabled, false);

    toggle('qualified', false);
    assert.equal(app.get('signature-level-error').hidden, false);
    assert.equal(app.get('signature-level-error').textContent, 'Choose at least one signature level.');
    assert.equal(app.get('start-signing').disabled, true);
    let prevented = false;
    app.get('signing-playground').handlers.submit({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(app.get('signature-level-settings').open, true);

    app.get('signType').value = 'eseal';
    app.get('signType').handlers.change();
    assert.equal(app.get('signature-level-options').disabled, true);
    assert.equal(app.get('eseal-level-note').hidden, false);
    assert.equal(app.get('signature-level-error').hidden, true);
    assert.equal(app.get('start-signing').disabled, false);

    toggle('qualified', true);
    assert.equal(body().allowed_signature_levels, undefined);
    app.get('signType').value = 'external';
    app.get('signType').handlers.change();
    assert.deepEqual(body().allowed_signature_levels, ['qualified']);
    toggle('simple', true);
    toggle('advanced', true);
    assert.equal(body().allowed_signature_levels, undefined);
});
