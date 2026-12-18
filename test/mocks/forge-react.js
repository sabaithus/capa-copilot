/**
 * Test double for @forge/react: every UI Kit component renders as a plain host element
 * named after it (x-Text, x-Button...), so react-test-renderer can mount the real panel,
 * admin and overview code and catch render errors (an undefined variable blanks the panel).
 * ForgeReconciler.render keeps the root element so a test can mount it as often as it needs.
 * test/ui.test.js checks that every name the frontend imports exists in the real package.
 */
import React from 'react';

const host = (name) => {
  const C = (props) => React.createElement(`x-${name}`, props, props.children);
  C.displayName = name;
  return C;
};

export const Box = host('Box');
export const Button = host('Button');
export const Checkbox = host('Checkbox');
export const DatePicker = host('DatePicker');
export const DynamicTable = host('DynamicTable');
export const Em = host('Em');
export const Heading = host('Heading');
export const Inline = host('Inline');
export const Label = host('Label');
export const LineChart = host('LineChart');
export const Link = host('Link');
export const List = host('List');
export const ListItem = host('ListItem');
export const LoadingButton = host('LoadingButton');
export const Lozenge = host('Lozenge');
export const ProgressBar = host('ProgressBar');
export const SectionMessage = host('SectionMessage');
export const Select = host('Select');
export const Spinner = host('Spinner');
export const Stack = host('Stack');
export const Strong = host('Strong');
export const Tab = host('Tab');
export const TabList = host('TabList');
export const TabPanel = host('TabPanel');
export const Tabs = host('Tabs');
export const Text = host('Text');
export const TextArea = host('TextArea');
export const Textfield = host('Textfield');
export const Tooltip = host('Tooltip');
export const UserPicker = host('UserPicker');
export const Badge = host('Badge');
export const xcss = (style) => style;

export const roots = [];
const ForgeReconciler = { render: (el) => roots.push(el) };
export default ForgeReconciler;
