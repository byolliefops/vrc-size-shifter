import {CustomParameter, Session} from "models/Session";
import {OSCClient} from "models/OSCClient";
import {OSCServer} from "models/OSCServer";
import {autocomplete, confirm, intro, log, select, spinner, SpinnerResult, text} from "@clack/prompts";
import {Settings} from "models/Settings";
import packageJson from "../../package.json";

interface Config {
    client: {
        host: string;
        port: number;
    },
    server: {
        host: string;
        port: number;
    }
}

export class VRCSizeShifter {
    // Session
    currentSession: Session|undefined;
    firstEyeHeight: number = -1;

    // Shell
    shellCurrentValue: string = '';
    promptController: AbortController;

    // OSC
    oscClient: OSCClient;
    oscServer: OSCServer;
    isOSCConnected: boolean = false;
    heartbeatTimeout: NodeJS.Timeout;

    constructor(config: Config) {
        intro(`VRCSizeShifter v${packageJson.version}`)
        this.promptController = new AbortController();
        this.oscClient = new OSCClient(config.client.host, config.client.port);
        this.oscServer = new OSCServer(config.server.host, config.server.port, async () => {
            const loadingSpinner = spinner()

            log.success(
                `OSC: Server started on ${config.server.host}:${config.server.port}\n`+
                `OSC: Sending messages to VRC on ${config.client.host}:${config.client.port}`
            )
            loadingSpinner.start('Waiting for connection');

            this.receiversInit(loadingSpinner);
        })
    }
    receiversInit(loadingSpinner: SpinnerResult)   {
        // VRC Avatar Handlers
        this.oscServer.addReceiver("/avatar/change", async (avatarId) => {
            if (typeof avatarId !== "string" || !avatarId) return;
            this.firstEyeHeight = -1;

            if (this.currentSession) {
                this.currentSession.stopScale();
                this.currentSession.customParameters.forEach(parameter => {
                    this.oscServer.removeReceiver(`/avatar/parameters/${parameter.name}`);
                    this.oscServer.removeReceiver(`/avatar/parameters/${parameter.name}/State`);
                    this.oscServer.removeReceiver(`/avatar/parameters/${parameter.name}/AutoReset`);
                })
                await this.currentSession.save();
            }
            this.currentSession = await Session.fetch(avatarId);
            this.currentSession.customParameters.forEach((parameter, index) => {
                this.oscServer.addReceiver(`/avatar/parameters/${parameter.name}`, (value) => {
                    if (!this.currentSession || typeof value !== "number") return;
                    if (this.currentSession.customParameters[index].value === value) return;
                    this.currentSession.customParameters[index].value = value;
                })
                this.oscServer.addReceiver(`/avatar/parameters/${parameter.name}/State`, (value) => {
                    if (!this.currentSession || typeof value !== "boolean") return;
                    if (this.currentSession.customParameters[index].state === value) return;
                    this.currentSession.customParameters[index].state = value;
                    this.currentSession.save();
                })
                this.oscServer.addReceiver(`/avatar/parameters/${parameter.name}/AutoReset`, (value) => {
                    if (!this.currentSession || typeof value !== "boolean") return;
                    if (this.currentSession.customParameters[index].autoReset === value) return;
                    this.currentSession.customParameters[index].autoReset = value;
                    this.currentSession.save();
                })
            })

            if (!this.currentSession.currentEyeHeight || this.currentSession.currentEyeHeight < 0 || !this.currentSession.autoRestore) {
                const initializationWait = setInterval(async () => {
                    if (!this.currentSession || this.firstEyeHeight < 0) return
                    this.currentSession.currentEyeHeight = this.firstEyeHeight;

                    if (!this.currentSession.defaultEyeHeight) {
                        this.currentSession.defaultEyeHeight = this.firstEyeHeight;
                    }

                    clearInterval(initializationWait);
                    await this.currentSession.save();
                }, 100);
            }

            if (this.currentSession.autoRestore) {
                this.currentSession.setScaleRateUnit(this.currentSession.scaleRateUnit)
                this.currentSession.setScaleRate(this.currentSession.scaleRate)

                if (this.currentSession.currentEyeHeight) {
                    this.currentSession.setEyeHeight(this.currentSession.currentEyeHeight);
                }

                this.currentSession.setScaleState(this.currentSession.state)
                if (this.currentSession.state !== Session.stopState) {
                    this.currentSession.startScale();
                }
            }
            this.currentSession.setAutoRestore(this.currentSession.autoRestore ?? false)
        })
        this.oscServer.addReceiver("/avatar/eyeheight", (value) => {
            if (!this.currentSession || typeof value !== "number") return;
            if (this.currentSession.state !== Session.stopState) return;

            if (this.firstEyeHeight < 0) {
                this.firstEyeHeight = value;
                return;
            }
            this.currentSession.currentEyeHeight = value;
        })

        // VRC Size Shifter
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/State", '/avatar/parameters/VRCSizeShifter/State'], (value) => {
            if (!this.currentSession || typeof value !== "number") return;
            if (this.currentSession.state === value) return;

            this.currentSession.state = value;
            this.currentSession.save();

            if (value === 0) {
                this.currentSession.stopScale();
                return;
            }
            this.currentSession.startScale();
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate", "/avatar/parameters/VRCSizeShifter/Rate"], (value) => {
            if (!this.currentSession || typeof value !== "number") return;
            if (this.currentSession.scaleRate === (value * 100)) return;
            this.currentSession.scaleRate = value * 100;
            this.currentSession.save();
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate/Unit", "/avatar/parameters/VRCSizeShifter/Rate/Unit"], (value) => {
            if (!this.currentSession || typeof value !== "number") return;
            if (this.currentSession.scaleRateUnit === value) return;
            this.currentSession.scaleRateUnit = <0|1>value;
            this.currentSession.updateScaleRate();
            this.currentSession.save();
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate/Meters", "/avatar/parameters/VRCSizeShifter/Rate/Meters"], (value) => {
            if (!this.currentSession || typeof value !== "number" || value === 0) return;
            if (value === 0) return;

            this.currentSession.setScaleRateUnit(Session.metersUnit);
            this.currentSession.setScaleRate(value * 100);
            this.currentSession.save();

            this.oscClient.sendSafeSS("Rate/Meters", "float", 0);
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Rate/Centimeters", "/avatar/parameters/VRCSizeShifter/Rate/Centimeters"], (value) => {
            if (!this.currentSession || typeof value !== "number" || value === 0) return;
            if (value === 0) return;

            this.currentSession.setScaleRateUnit(Session.centimetersUnit);
            this.currentSession.setScaleRate(value * 100);
            this.currentSession.save();

            this.oscClient.sendSafeSS("Rate/Centimeters", "float", 0);
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Settings/AutoRestore", "/avatar/parameters/VRCSizeShifter/Settings/AutoRestore"], (value) => {
            if (!this.currentSession || typeof value !== "boolean") return;
            if (this.currentSession.autoRestore === value) return;
            this.currentSession.autoRestore = value;
            this.currentSession.save();
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/ResetHeight", "/avatar/parameters/VRCSizeShifter/ResetHeight"], (value) => {
            if (!this.currentSession || typeof value !== "boolean") return;
            if (!value) return;

            this.currentSession.resetHeight();
            this.currentSession.save();

            this.oscClient.sendSafeSS("ResetHeight", "boolean", false);
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Settings/Reset", "/avatar/parameters/VRCSizeShifter/Settings/Reset"], (value) => {
            if (!this.currentSession || typeof value !== "boolean") return;
            if (!value) return;

            this.currentSession.reset();
            this.currentSession.save();

            this.oscClient.sendSafeSS("Settings/Reset", "boolean", false);
        })
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Settings/DefaultHeight", "/avatar/parameters/VRCSizeShifter/Settings/DefaultHeight"], (value) => {
            if (!this.currentSession || typeof value !== "boolean") return;
            if (!value) return;

            this.currentSession.defaultEyeHeight = this.currentSession.currentEyeHeight;
            this.currentSession.save();

            this.oscClient.sendSafeSS("Settings/DefaultHeight", "boolean", false);
        })

        // Heartbeat
        this.oscServer.addReceiver(["/avatar/parameters/VRCScaler/Heartbeat", "/avatar/parameters/VRCSizeShifter/Heartbeat"], async () => {
            clearTimeout(this.heartbeatTimeout);

            if (!this.isOSCConnected && this.currentSession) {
                this.isOSCConnected = true;
                loadingSpinner.stop("Connected");
                await this.shellInit(loadingSpinner);
            } else if (!this.isOSCConnected && !this.currentSession) {
                loadingSpinner.message("Waiting for avatar initialization (try reloading OSC or your avatar)");
            }

            this.heartbeatTimeout = setTimeout(() => {
                if (!this.currentSession || !this.isOSCConnected) return;
                this.isOSCConnected = false;
                this.promptController.abort();

                if (!this.currentSession.autoRestore) this.currentSession.state = Session.stopState;
                this.currentSession.stopScale();

                this.currentSession.save().then(() => {
                    log.warn("Connection lost");
                    loadingSpinner.start("Waiting for connection");
                });
            }, 1000);
        })
        setInterval(() => {
            this.oscClient.sendSafeSS("Heartbeat", "boolean", true).then((response)=> {
                if (response.success) return;
                loadingSpinner.message(`Waiting for connection (${response.error})`);
            })
        }, 100);
    }
    async shellInit(loadingSpinner: SpinnerResult) {
        if (this.promptController) this.promptController.abort();
        this.promptController = new AbortController();

        const settings = await Settings.fetch();
        const action = await autocomplete({
            message: 'Select an action:',
            placeholder: 'Type to search...',
            initialValue: this.shellCurrentValue,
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
            signal: this.promptController.signal,
            filter: (search, option) => {
                if (option.value.includes("divider")) return false;
                return !!(option.value.includes(search) || option.hint && option.hint.includes(search));
            }
        });

        if (typeof action === 'string') this.shellCurrentValue = action;
        if (this.currentSession && this.isOSCConnected) {
            switch (action) {
                case 'grow':
                    this.currentSession.setScaleState(Session.growState);
                    this.currentSession.startScale();
                    await this.currentSession.save();
                    break;
                case 'shrink':
                    this.currentSession.setScaleState(Session.shrinkState);
                    this.currentSession.startScale();
                    await this.currentSession.save();
                    break;
                case 'stop':
                    this.currentSession.setScaleState(Session.stopState);
                    this.currentSession.stopScale();
                    await this.currentSession.save();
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
                    this.currentSession.setScaleRate(parseFloat(rate));
                    this.currentSession.setScaleRateUnit(unit);
                    await this.currentSession.save();
                    break;
                case 'scaling-unit-meters':
                    this.currentSession.setScaleRateUnit(Session.metersUnit);
                    this.currentSession.updateScaleRate();
                    await this.currentSession.save();
                    break;
                case 'scaling-unit-centimeters':
                    this.currentSession.setScaleRateUnit(Session.centimetersUnit);
                    this.currentSession.updateScaleRate();
                    await this.currentSession.save();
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
                    this.currentSession.customParameters = [...this.currentSession.customParameters ?? [], newParameter];

                    await this.currentSession.save();
                    break;
                case 'custom-edit':
                    const parameterListMenu = async (menuFunction: Function) => {
                        if (!this.currentSession) return;

                        const parameterOptions = this.currentSession.customParameters.map(((parameter, index) => {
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
                            parameter: this.currentSession.customParameters[selectedParameter]
                        });
                    }
                    const editMenu =  async (selectedParameter: { index: number, parameter: CustomParameter }, selectedOption: string = "") => {
                        if (!this.currentSession) return;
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
                                this.currentSession.customParameters[selectedParameter.index].name = name;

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
                                this.currentSession.customParameters[selectedParameter.index].rate = parseFloat(rate);
                                this.currentSession.customParameters[selectedParameter.index].unit = rate.includes("cm") ? Session.centimetersUnit : Session.metersUnit;

                                break;
                            case "autoReset":
                                this.currentSession.customParameters[selectedParameter.index].autoReset = !this.currentSession.customParameters[selectedParameter.index].autoReset;
                                break;
                            case "state":
                                this.currentSession.customParameters[selectedParameter.index].state = !this.currentSession.customParameters[selectedParameter.index].state;
                                break;
                            case "delete":
                                const response = await confirm({
                                    message: `Confirm the deletion of the parameter "${selectedParameter.parameter.name}":`,
                                    active: "Yes",
                                    inactive: "No"
                                })
                                if (!response) break;
                                this.currentSession.customParameters = this.currentSession.customParameters.filter(parameter => !parameter.name.includes(selectedParameter.parameter.name));
                                await this.currentSession.save();
                                await parameterListMenu(editMenu)
                                return;
                            default:
                                await parameterListMenu(editMenu)
                                return;
                        }
                        await this.currentSession.save();

                        await editMenu(selectedParameter, typeof editResponse == "string" ? editResponse : selectedOption);
                    }
                    await parameterListMenu(editMenu);
                    break;
                case 'set-default-height':
                    this.currentSession.defaultEyeHeight = this.currentSession.currentEyeHeight;
                    await this.currentSession.save();
                    break;
                case 'reset-session-settings':
                    this.currentSession.reset();
                    await this.currentSession.save();
                    break;
                case 'reset-height':
                    this.currentSession.resetHeight();
                    await this.currentSession.save();
                    break;
                case 'min-height':
                    const minHeight = await text({ message: "Enter minimum height (m):" })
                    if (typeof minHeight !== 'string') break;
                    settings.minEyeHeight = parseFloat(minHeight);
                    await settings.save();
                    break;
                case 'max-height':
                    const maxHeight = await text({ message: "Enter maximum height (m):" })
                    if (typeof maxHeight !== 'string') break;
                    settings.maxEyeHeight = parseFloat(maxHeight);
                    await settings.save();
                    break;
                case 'reset-vrcsizeshifter-settings':
                    settings.reset();
                    await settings.save();
                    break;
                case 'exit':
                    process.exit(0);
            }

            if (this.currentSession && this.isOSCConnected) {
                await this.shellInit(loadingSpinner);
            }
        }
    }
}