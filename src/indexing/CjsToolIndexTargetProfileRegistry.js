import { DefaultIndexProfileData } from "./defaultIndexProfiles.js";
import { CjsToolIndexTargetProfile, normalizeIndexTargetId } from "./CjsToolIndexTargetProfile.js";

/**
 * Immutable registry of target-keyed remote acquisition profiles.
 */
export class CjsToolIndexTargetProfileRegistry
{

    #profiles = null;

    /**
     * Creates an immutable registry from target-profile-shaped values.
     *
     * The first profile's target becomes `defaultTarget`.
     *
     * @param {Iterable<CjsToolIndexTargetProfile|object>} [profiles=DefaultIndexProfileData]
     *   Profiles, or the data `CjsToolIndexTargetProfile` takes, in
     *   registration order.
     * @throws {TypeError} When a profile is invalid, two share a target, or
     *   none is given.
     */
    constructor(profiles = DefaultIndexProfileData)
    {
        this.#profiles = new Map();

        for (const value of profiles)
        {
            const profile = CjsToolIndexTargetProfile.from(value);

            if (this.#profiles.has(profile.target))
            {
                throw new TypeError(`Duplicate index target profile: ${profile.target}`);
            }

            this.#profiles.set(profile.target, profile);
        }

        if (this.#profiles.size === 0)
        {
            throw new TypeError("Index target profile registry requires at least one profile");
        }

        this.defaultTarget = this.#profiles.keys().next().value;
        Object.freeze(this);
    }

    /**
     * Gets an acquisition profile by its unique target identity.
     *
     * @param {string} [target=this.defaultTarget] Target id; matched
     *   case-insensitively.
     * @returns {CjsToolIndexTargetProfile} The registered profile.
     * @throws {TypeError} When the target id is invalid.
     * @throws {Error} When no profile is registered for the target.
     */
    Get(target = this.defaultTarget)
    {
        const targetId = normalizeIndexTargetId(target);
        const profile = this.#profiles.get(targetId);

        if (!profile)
        {
            throw new Error(`Index target profile not found: ${targetId}`);
        }

        return profile;
    }

    /**
     * Checks whether a target acquisition profile is registered.
     *
     * @param {string} target Target id; matched case-insensitively.
     * @returns {boolean} True when a profile is registered for the target.
     * @throws {TypeError} When the target id is invalid.
     */
    Has(target)
    {
        return this.#profiles.has(normalizeIndexTargetId(target));
    }

    /**
     * Lists profiles in deterministic registration order.
     *
     * @returns {ReadonlyArray<CjsToolIndexTargetProfile>} A frozen array of the
     *   registered profiles.
     */
    List()
    {
        return Object.freeze([...this.#profiles.values()]);
    }

}
