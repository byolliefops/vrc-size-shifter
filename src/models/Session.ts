import {fetchFile, saveFile} from "@/utils/filesystem";
import {Settings} from "models/Settings";
import {vrcSizeShifter} from "@/index";

const filePath = 'VRCSizeShifter_Sessions.json';
let scalerTimer: NodeJS.Timeout | undefined;

export class CustomParameter {
    state: boolean;
    name: string;
    rate: number;
    value: number = 0;
    autoReset: boolean = false;
    unit: 0|1;

    constructor(name: string, rate: number, unit: 0|1, state: boolean = true, autoReset: boolean = false) {
        this.name = name;
        this.rate = rate;
        this.unit = unit;
        this.state = state;
        this.autoReset = autoReset;
    }
}
export class Session {
    // Avatar Data
    avatarId: string;
    currentEyeHeight?: number;
    defaultEyeHeight?: number;

    // Scaling Data
    state: number = 0;
    scaleRate: number = 1;
    scaleRateUnit: 0|1 = 0; // 0: meters, 1: centimeters

    // Session Settings
    autoRestore: boolean = false;

    // CustomParameters
    customParameters: CustomParameter[] = new Array<CustomParameter>();

    // Units
    static metersUnit: 0 = 0;
    static centimetersUnit: 1 = 1;

    // States
    static growState = 1;
    static stopState = 0;
    static shrinkState = -1;

    constructor(avatarId: string) {
        this.avatarId = avatarId;
    }

    // Setter Functions
    setEyeHeight(value: number) {
        this.currentEyeHeight = value;
        vrcSizeShifter.oscClient.sendSafe('/avatar/eyeheight', 'float', value)
    }
    setScaleState(value: number) {
        this.state = value;
        vrcSizeShifter.oscClient.sendSafeSS("State", "float", value);
    }
    setScaleRate(value: number) {
        this.scaleRate = value;
        vrcSizeShifter.oscClient.sendSafeSS("Rate", "float", value / 100);
    }
    setScaleRateUnit(value: 0|1) {
        this.scaleRateUnit = value;
        vrcSizeShifter.oscClient.sendSafeSS("Rate/Unit", "float", value);
    }
    setAutoRestore(value: boolean) {
        this.autoRestore = value;
        vrcSizeShifter.oscClient.sendSafeSS("Settings/AutoRestore", "boolean", value);
    }
    updateScaleRate() {
        if (this.scaleRateUnit === Session.metersUnit) {
            this.setScaleRate(this.scaleRate / 100);
            return;
        }
        if (this.scaleRateUnit === Session.centimetersUnit) {
            this.setScaleRate(this.scaleRate * 100);
            return;
        }
    }

    // Reset Functions
    reset() {
        if (!this.defaultEyeHeight) return;
        this.stopScale();
        this.setEyeHeight(this.defaultEyeHeight);
        this.setScaleRateUnit(Session.metersUnit)
        this.setScaleState(Session.stopState);
        this.setScaleRate(1);
        this.resetCustomParameters()
    }
    resetHeight() {
        if (!this.defaultEyeHeight) return;
        this.stopScale();
        this.setScaleState(Session.stopState);
        this.setEyeHeight(this.defaultEyeHeight);
        this.resetCustomParameters(true)
    }
    resetCustomParameters(autoReset: boolean = false) {
        const parameters = autoReset ? this.customParameters.filter(parameter => parameter.autoReset) : this.customParameters;
        parameters.forEach((parameter, index) => {
            parameter.value = 0;
            vrcSizeShifter.oscClient.sendSafe(`/avatar/parameters/${parameter.name}`, "float", 0);
            this.customParameters[index] = parameter;
        })
    }

    // Scale Controllers
    startScale() {
        if (this.state === 0 || !this.currentEyeHeight || !this.scaleRate) return;
        if (scalerTimer) clearInterval(scalerTimer);

        Settings.fetch().then(settings => {
            scalerTimer = setInterval(() => {
                if (!this.currentEyeHeight || !this.scaleRate) {
                    if (scalerTimer) clearInterval(scalerTimer);
                    return;
                }

                if (this.state === Session.stopState) {
                    if (scalerTimer) clearInterval(scalerTimer);
                    this.setScaleState(Session.stopState);
                    return;
                }

                if (this.state === Session.shrinkState && this.currentEyeHeight <= settings.minEyeHeight) {
                    if (scalerTimer) clearInterval(scalerTimer);
                    this.setEyeHeight(settings.minEyeHeight);
                    this.setScaleState(Session.stopState);
                    return;
                }

                if (this.state === Session.growState && this.currentEyeHeight >= settings.maxEyeHeight) {
                    if (scalerTimer) clearInterval(scalerTimer);
                    this.setEyeHeight(settings.maxEyeHeight);
                    this.setScaleState(Session.stopState);
                    return;
                }

                this.customParameters.forEach((parameter, index) => {
                    if (!parameter.state) return;

                    const scaleRate = this.scaleRateUnit == 0 ? this.scaleRate : this.scaleRate / 100;
                    const paramRate = parameter.unit == 0 ? parameter.rate : parameter.rate / 100;
                    const progress = ( this.state * ( scaleRate / paramRate ) ) / 100 / 100;
                    parameter.value = Math.min(Math.max(parameter.value + progress, 0), 1);

                    vrcSizeShifter.oscClient.sendSafe(`/avatar/parameters/${parameter.name}`, "float", parameter.value);
                    this.customParameters[index] = parameter;
                })

                // Current Eye Height + State (-1/1) * ( ScaleRate (meters / centimeters) / 100 (iterations per second) )
                let nextEyeHeight = this.currentEyeHeight + this.state * ( ( this.scaleRateUnit == 0 ? this.scaleRate : this.scaleRate / 100 ) / 100 );
                this.setEyeHeight(Math.min(Math.max(nextEyeHeight, settings.minEyeHeight), settings.maxEyeHeight));
            }, 1000 / 100);
        })
    }
    stopScale() {
        if (scalerTimer) clearInterval(scalerTimer);
    }

    // Data Functions
    async save() {
        const currentData = (await fetchFile(filePath)) ?? [];
        const sessions = currentData.filter((item: Session) => item.avatarId !== this.avatarId) ?? [];
        await saveFile(filePath, [...sessions, this]);
    }
    static async fetch(avatarId: string): Promise<Session> {
        const session = new Session(avatarId);
        const currentData = (await fetchFile(filePath)) ?? [];

        const sessionData = currentData.find((item: Session) => item.avatarId === avatarId);
        if (sessionData) {
            session.currentEyeHeight = sessionData.currentEyeHeight;
            session.defaultEyeHeight = sessionData.defaultEyeHeight;
            session.state = sessionData.state;
            session.scaleRate = sessionData.scaleRate;
            session.scaleRateUnit = sessionData.scaleRateUnit;
            session.autoRestore = sessionData.autoRestore;
            session.customParameters = sessionData.customParameters;
        }

        return session;
    }
}