import {Client} from "node-osc";
import {OscClient} from "models/oscClient";
import {parseArgs} from "util";
import {OscServer} from "models/oscServer";
import {Session} from "models/session";
import {
    autocomplete,
    intro,
    log,
    spinner,
    SpinnerResult,
    text,
    group,
    confirm,
    cancel, isCancel, select
} from '@clack/prompts';
import {Settings} from "models/settings";
import packageJson from "../package.json" with { type: "json" };
import {CustomParameter} from "models/customParameters";

// Launch Args
const { values: params } = parseArgs({
    options: {
        "osc-client-host": {
            type: "string",
            default: "127.0.0.1"
        },
        "osc-client-port": {
            type: "string",
            default: "9000"
        },
        "osc-server-host": {
            type: "string",
            default: "127.0.0.1"
        },
        "osc-server-port": {
            type: "string",
            default: "9001"
        }
    },
    strict: false,
});

// Session
let currentSession: Session;
let firstEyeHeight: number = -1;

// OSC
let oscClient: OscClient;
let oscServer: OscServer;
let isOSCConnected: boolean = false;
let heartbeatTimeout: NodeJS.Timeout;

// Shell
let shellCurrentValue: string = '';
let promptController: AbortController;

const startAvatarHandlers = () => {
    oscServer.addReceiver("/avatar/change", async (avatarId) => {
        if (typeof avatarId !== "string" || !avatarId) return;
        firstEyeHeight = -1;

        if (currentSession) {
            currentSession.stopScale();
            currentSession.customParameters.forEach(parameter => {
                oscServer.removeReceiver(`/avatar/parameters/${parameter.name}`);
                oscServer.removeReceiver(`/avatar/parameters/${parameter.name}/State`);
                oscServer.removeReceiver(`/avatar/parameters/${parameter.name}/AutoReset`);
            })
            await currentSession.save();
        }
        currentSession = await Session.fetch(avatarId);
        currentSession.customParameters.forEach((parameter, index) => {
            oscServer.addReceiver(`/avatar/parameters/${parameter.name}`, (value) => {
                if (!currentSession || typeof value !== "number") return;
                if (currentSession.customParameters[index].value === value) return;
                currentSession.customParameters[index].value = value;
            })
            oscServer.addReceiver(`/avatar/parameters/${parameter.name}/State`, (value) => {
                if (!currentSession || typeof value !== "boolean") return;
                if (currentSession.customParameters[index].state === value) return;
                currentSession.customParameters[index].state = value;
                currentSession.save();
            })
            oscServer.addReceiver(`/avatar/parameters/${parameter.name}/AutoReset`, (value) => {
                if (!currentSession || typeof value !== "boolean") return;
                if (currentSession.customParameters[index].autoReset === value) return;
                currentSession.customParameters[index].autoReset = value;
                currentSession.save();
            })
        })

        if (!currentSession.currentEyeHeight || currentSession.currentEyeHeight < 0 || !currentSession.autoRestore) {
            const initializationWait = setInterval(async () => {
                if (firstEyeHeight < 0) return
                currentSession.currentEyeHeight = firstEyeHeight;

                if (!currentSession.defaultEyeHeight) {
                    currentSession.defaultEyeHeight = firstEyeHeight;
                }

                clearInterval(initializationWait);
                await currentSession.save();
            }, 100);
        }

        if (currentSession.autoRestore) {
            currentSession.setScaleRateUnit(currentSession.scaleRateUnit)
            currentSession.setScaleRate(currentSession.scaleRate)

            if (currentSession.currentEyeHeight) {
                currentSession.setEyeHeight(currentSession.currentEyeHeight);
            }

            currentSession.setScaleState(currentSession.state)
            if (currentSession.state !== Session.stopState) {
                currentSession.startScale();
            }
        }
        currentSession.setAutoRestore(currentSession.autoRestore ?? false)
    })

    oscServer.addReceiver("/avatar/eyeheight", (value) => {
        if (!currentSession || typeof value !== "number") return;
        if (currentSession.state !== Session.stopState) return;

        if (firstEyeHeight < 0) {
            firstEyeHeight = value;
            return;
        }
        currentSession.currentEyeHeight = value;
    })
}

const startVRCHandlers = (loadingSpinner: SpinnerResult)=> {
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/State", '/avatar/parameters/VRCSizeShifter/State'], (value) => {
        if (!currentSession || typeof value !== "number") return;
        if (currentSession.state === value) return;

        currentSession.state = value;
        currentSession.save();

        if (value === 0) {
            currentSession.stopScale();
            return;
        }
        currentSession.startScale();
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate", "/avatar/parameters/VRCSizeShifter/Rate"], (value) => {
        if (!currentSession || typeof value !== "number") return;
        if (currentSession.scaleRate === (value * 100)) return;
        currentSession.scaleRate = value * 100;
        currentSession.save();
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate/Unit", "/avatar/parameters/VRCSizeShifter/Rate/Unit"], (value) => {
        if (!currentSession || typeof value !== "number") return;
        if (currentSession.scaleRateUnit === value) return;
        currentSession.scaleRateUnit = <0|1>value;
        currentSession.updateScaleRate();
        currentSession.save();
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate/Meters", "/avatar/parameters/VRCSizeShifter/Rate/Meters"], (value) => {
        if (!currentSession || typeof value !== "number" || value === 0) return;
        if (value === 0) return;

        currentSession.setScaleRateUnit(Session.metersUnit);
        currentSession.setScaleRate(value * 100);
        currentSession.save();

        oscClient.sendSafeSS("Rate/Meters", "float", 0);
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate/Centimeters", "/avatar/parameters/VRCSizeShifter/Rate/Centimeters"], (value) => {
        if (!currentSession || typeof value !== "number" || value === 0) return;
        if (value === 0) return;

        currentSession.setScaleRateUnit(Session.centimetersUnit);
        currentSession.setScaleRate(value * 100);
        currentSession.save();

        oscClient.sendSafeSS("Rate/Centimeters", "float", 0);
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Settings/AutoRestore", "/avatar/parameters/VRCSizeShifter/Settings/AutoRestore"], (value) => {
        if (!currentSession || typeof value !== "boolean") return;
        if (currentSession.autoRestore === value) return;
        currentSession.autoRestore = value;
        currentSession.save();
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/ResetHeight", "/avatar/parameters/VRCSizeShifter/ResetHeight"], (value) => {
        if (!currentSession || typeof value !== "boolean") return;
        if (!value) return;

        currentSession.resetHeight();
        currentSession.save();

        oscClient.sendSafeSS("ResetHeight", "boolean", false);
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Settings/Reset", "/avatar/parameters/VRCSizeShifter/Settings/Reset"], (value) => {
        if (!currentSession || typeof value !== "boolean") return;
        if (!value) return;

        currentSession.reset();
        currentSession.save();

        oscClient.sendSafeSS("Settings/Reset", "boolean", false);
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Settings/DefaultHeight", "/avatar/parameters/VRCSizeShifter/Settings/DefaultHeight"], (value) => {
        if (!currentSession || typeof value !== "boolean") return;
        if (!value) return;

        currentSession.defaultEyeHeight = currentSession.currentEyeHeight;
        currentSession.save();

        oscClient.sendSafeSS("Settings/DefaultHeight", "boolean", false);
    })
    oscServer.addReceiver(["/avatar/parameters/VRCScaler/Heartbeat", "/avatar/parameters/VRCSizeShifter/Heartbeat"], async () => {
        clearTimeout(heartbeatTimeout);

        if (!isOSCConnected && currentSession) {
            isOSCConnected = true;
            loadingSpinner.stop("Connected");
            await startShell(loadingSpinner);
        }

        heartbeatTimeout = setTimeout(() => {
            if (!currentSession || !isOSCConnected) return;
            isOSCConnected = false;
            promptController.abort();

            if (!currentSession.autoRestore) currentSession.state = Session.stopState;
            currentSession.stopScale();

            currentSession.save().then(() => {
                log.warn("Connection lost");
                loadingSpinner.start("Waiting for connection");
            });
        }, 1000);
    })
    setInterval(() => {
        oscClient.sendSafeSS("Heartbeat", "boolean", true).then((response)=> {
            if (response.success) return;
            loadingSpinner.message(`Waiting for connection (${response.error})`);
        })
    }, 100);
}
const startShell = async (loadingSpinner: SpinnerResult)=> {
    if (promptController) promptController.abort();
    const settings = await Settings.fetch();
    promptController = new AbortController();

    const action = await autocomplete({
        message: 'Select an action:',
        placeholder: 'Type to search...',
        initialValue: shellCurrentValue,
        options: [
            { value: 'divider1', label: '── Scale ──' },
            { value: 'grow', label: 'Grow' },
            { value: 'stop', label: 'Stop' },
            { value: 'shrink', label: 'Shrink' },
            { value: 'divider2', label: '── Speed ──' },
            { value: 'scaling-rate', label: 'Set Speed', hint: 'Set the scaling speed' },
            { value: 'scaling-unit-meters', label: 'Set Unit: m/s', hint: 'Set the scaling unit to m/s' },
            { value: 'scaling-unit-centimeters', label: 'Set Unit: cm/s', hint: 'Set the scaling unit to cm/s' },
            { value: 'divider5', label: '── Custom Parameters ──' },
            { value: 'custom-add', label: 'Add Custom Parameters' },
            { value: 'custom-edit', label: 'Edit Custom Parameters' },
            { value: 'divider3', label: '── Session Settings ──' },
            { value: 'set-default-height', label: 'Set Default Height', hint: `Set the default height to the current height` },
            { value: 'reset-height', label: 'Reset Height' },
            { value: 'reset-session-settings', label: 'Reset Session Settings' },
            { value: 'divider4', label: '── VRCSizeShifter Settings ──' },
            { value: 'min-height', label: 'Set Minimum Height' },
            { value: 'max-height', label: 'Set Maximum Height' },
            { value: 'reset-vrcsizeshifter-settings', label: 'Reset VRCSizeShifter Settings' },
            { value: 'divider5', label: '──' },
            { value: 'exit', label: 'Exit' },
        ],
        signal: promptController.signal,
        filter: (search, option) => {
            if (option.value.includes("divider")) return false;
            return !!(option.value.includes(search) || option.hint && option.hint.includes(search));
        }
    });

    let response;
    if (typeof action === 'string') shellCurrentValue = action;
    if (currentSession && isOSCConnected) {
        switch (action) {
            case 'grow':
                currentSession.setScaleState(Session.growState);
                currentSession.startScale();
                await currentSession.save();
                break;
            case 'shrink':
                currentSession.setScaleState(Session.shrinkState);
                currentSession.startScale();
                await currentSession.save();
                break;
            case 'stop':
                currentSession.setScaleState(Session.stopState);
                currentSession.stopScale();
                await currentSession.save();
                break;
            case 'scaling-rate':
                const rate = await text({
                    message: `Enter scaling rate per second:`,
                    placeholder: "5m, 0.5cm",
                    validate: response => {
                        if (!response) {
                            return Error("You must specify a response.");
                        }
                        if (!parseFloat(response)) {
                            return Error("You must specify a valid response.");
                        }
                        if (!response?.includes("cm") && !response?.includes("m")) {
                            return Error("You must specify a unit. (ex.: 0.5m, 0.5cm)")
                        }
                    }
                })
                if (typeof rate !== 'string') break;
                const unit= rate.includes("cm") ? Session.centimetersUnit : Session.metersUnit;
                currentSession.setScaleRate(parseFloat(rate));
                currentSession.setScaleRateUnit(unit);
                await currentSession.save();
                break;
            case 'scaling-unit-meters':
                currentSession.setScaleRateUnit(Session.metersUnit);
                currentSession.updateScaleRate();
                await currentSession.save();
                break;
            case 'scaling-unit-centimeters':
                currentSession.setScaleRateUnit(Session.centimetersUnit);
                currentSession.updateScaleRate();
                await currentSession.save();
                break;
            case 'custom-add':
                const parameterName = await text({
                    message: "Enter the parameter name: (do not include /avatar/parameters)" ,
                    validate: response => {
                        if (!response) {
                            return Error("You must specify a response.");
                        }
                    }
                });
                if (typeof parameterName !== 'string') break;

                const parameterRate = await text({
                    message: `Enter the increase speed of the parameter: (cms or meters per %)`,
                    placeholder: "5m, 0.5cm",
                    validate: response => {
                        if (!response) {
                            return Error("You must specify a response.");
                        }
                        if (!parseFloat(response)) {
                            return Error("You must specify a valid response.");
                        }
                        if (!response?.includes("cm") && !response?.includes("m")) {
                            return Error("You must specify a unit. (ex.: 0.5m, 0.5cm)")
                        }
                    }
                });
                if (typeof parameterRate !== 'string') break;
                const parameterUnit= parameterRate.includes("cm") ? Session.centimetersUnit : Session.metersUnit;

                const parameterState = await confirm({
                    message: `Enable the parameter:`,
                    active: "Yes",
                    inactive: "No"
                })
                if (typeof parameterState !== 'boolean') break;

                const parameterAutoReset = await confirm({
                    message: `Reset the parameter when the height is reset:`,
                    active: "Yes",
                    inactive: "No"
                });
                if (typeof parameterAutoReset !== 'boolean') break;

                const newParameter = new CustomParameter(parameterName, parseFloat(parameterRate), parameterUnit, parameterState, parameterAutoReset);
                currentSession.customParameters = [...currentSession.customParameters ?? [], newParameter];

                await currentSession.save();
                break;
            case 'custom-edit':
                const parameterListMenu = async (menuFunction: Function) => {
                    const parameterOptions = currentSession.customParameters.map(((parameter, index) => {
                        return {
                            value: index,
                            label: parameter.name
                        }
                    }))

                    const selectedParameter = await select({
                        message: "Select a parameter to edit:",
                        options: [
                            ...parameterOptions,
                            { label: "Return to main menu", value: -1 }
                        ]
                    })

                    if (selectedParameter === -1 || typeof selectedParameter !== "number") return;

                    await menuFunction({
                        index: selectedParameter,
                        parameter: currentSession.customParameters[selectedParameter]
                    });
                }
                const editMenu =  async (selectedParameter: { index: number, parameter: CustomParameter }, selectedOption: string = "") => {
                    const editResponse = await select({
                        message: "Select an option to edit:",
                        options: [
                            { label: `Enabled: ${selectedParameter.parameter.state}`, value: "state" },
                            { label: `Parameter name: ${selectedParameter.parameter.name}`, value: "name" },
                            { label: `Speed: ${selectedParameter.parameter.rate}${selectedParameter.parameter.unit == 0 ? "m" : "cm"}/%`, value: "rate" },
                            { label: `Auto reset: ${selectedParameter.parameter.autoReset}`, value: "autoReset" },
                            { label: `Delete`, value: "delete" },
                            { label: "Return to parameters", value: "exit" },
                        ],
                        initialValue: selectedOption
                    })

                    switch (editResponse) {
                        case "name":
                            const name = await text({
                                message: "Enter the parameter name: (do not include /avatar/parameters)" ,
                                validate: response => {
                                    if (!response) {
                                        return Error("You must specify a response.");
                                    }
                                }
                            })

                            if (typeof name !== "string") break;
                            currentSession.customParameters[selectedParameter.index].name = name;

                            break;
                        case "rate":
                            const rate = await text({
                                message: `Enter the increase speed of the parameter: (cms or meters per %)`,
                                placeholder: "5m, 0.5cm",
                                validate: response => {
                                    if (!response) {
                                        return Error("You must specify a response.");
                                    }
                                    if (!parseFloat(response)) {
                                        return Error("You must specify a valid response.");
                                    }
                                    if (!response?.includes("cm") && !response?.includes("m")) {
                                        return Error("You must specify a unit. (ex.: 0.5m, 0.5cm)")
                                    }
                                }
                            });

                            if (typeof rate !== 'string') break;
                            currentSession.customParameters[selectedParameter.index].rate = parseFloat(rate);
                            currentSession.customParameters[selectedParameter.index].unit = rate.includes("cm") ? Session.centimetersUnit : Session.metersUnit;

                            break;
                        case "autoReset":
                            currentSession.customParameters[selectedParameter.index].autoReset = !currentSession.customParameters[selectedParameter.index].autoReset;
                            break;
                        case "state":
                            currentSession.customParameters[selectedParameter.index].state = !currentSession.customParameters[selectedParameter.index].state;
                            break;
                        case "delete":
                            const response = await confirm({
                                message: `Confirm the deletion of the parameter "${selectedParameter.parameter.name}":`,
                                active: "Yes",
                                inactive: "No"
                            })
                            if (!response) break;
                            currentSession.customParameters = currentSession.customParameters.filter(parameter => !parameter.name.includes(selectedParameter.parameter.name));
                            await currentSession.save();
                            await parameterListMenu(editMenu)
                            return;
                        default:
                            await parameterListMenu(editMenu)
                            return;
                    }

                    await currentSession.save();
                    await editMenu(selectedParameter, typeof editResponse == "string" ? editResponse : selectedOption);
                }
                await parameterListMenu(editMenu);
                break;
            case 'set-default-height':
                currentSession.defaultEyeHeight = currentSession.currentEyeHeight;
                await currentSession.save();
                break;
            case 'reset-session-settings':
                currentSession.reset();
                await currentSession.save();
                break;
            case 'reset-height':
                currentSession.resetHeight();
                await currentSession.save();
                break;
            case 'min-height':
                response = await text({ message: "Enter minimum height (m):" })
                if (typeof response !== 'string') break;
                settings.minEyeHeight = parseFloat(response);
                await settings.save();
                break;
            case 'max-height':
                response = await text({ message: "Enter maximum height (m):" })
                if (typeof response !== 'string') break;
                settings.maxEyeHeight = parseFloat(response);
                await settings.save();
                break;
            case 'reset-vrcsizeshifter-settings':
                settings.reset();
                await settings.save();
                break;
            case 'exit':
                process.exit(0);
        }
    }

    if (currentSession && isOSCConnected) {
        await startShell(loadingSpinner);
    }
}

if (typeof params["osc-client-host"] !== 'string' || typeof params["osc-client-port"] !== 'string') process.exit(1);
if (typeof params["osc-server-port"] !== "string" || typeof params["osc-server-host"] !== "string") process.exit(1);

intro(`VRCSizeShifter v${packageJson.version}`)

oscClient = new OscClient(params["osc-client-host"], parseInt(params["osc-client-port"]));
oscServer = new OscServer(params["osc-server-host"], parseInt(params["osc-server-port"]), async () => {
    log.success(
        `OSC: Server started on ${params["osc-server-host"]}:${params["osc-server-port"]}\n`+
        `OSC: Sending messages to VRC on ${params["osc-client-host"]}:${params["osc-client-port"]}`
    )

    const loadingSpinner = spinner()
    loadingSpinner.start('Waiting for connection');

    startAvatarHandlers();
    startVRCHandlers(loadingSpinner);
})

export { oscClient }