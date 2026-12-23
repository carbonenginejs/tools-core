let runtimeDefaults;

/**
 * Loads the graph-class families, once, when something needs them: the
 * default-expanded SOF projection, or a build that inlines a document, which
 * resMan reads as an object. Opening a catalogue does not pay for them.
 *
 * @returns {Promise<import("@carbonenginejs/runtime/blue").BlueClasses>} Blue's class registry, once the
 *   families are registered; the same promise on every call.
 */
export async function PrepareSofDefaults()
{
    runtimeDefaults ??= Promise.all([
        import("@carbonenginejs/runtime/blue"),
        import("@carbonenginejs/runtime/trinity"),
        import("@carbonenginejs/runtime/audio/trinity"),
    ]).then(([{ blue }]) => blue.classes);
    return runtimeDefaults;
}

/**
 * Constructs without Initialize and writes its persisted values, runtime class defaults included.
 *
 * @param {object} values Model values whose `_type` names a registered class.
 * @returns {Promise<object>} The object's values in full, with `_type` on every object.
 */
export async function ExpandSofDefaults(values)
{
    const classes = await PrepareSofDefaults();
    const Class = classes.GetClassRegistration(values._type).type;
    return classes.graph.GetValues(classes.graph.ClassFrom(Class, values, { skipInitialize: true }));
}
