// TODO: Add auto reset setting
export class CustomParameter {
    state: boolean;
    name: string;
    rate: number;
    value: number = 0;
    unit: 0|1;

    constructor(name: string, rate: number, unit: 0|1, state: boolean) {
        this.name = name;
        this.rate = rate;
        this.unit = unit;
        this.state = state;
    }
}